/**
 * Background job kind definitions for all 8 Scene Workshop AI operations:
 * - `scene.master`           (lock: `scene:<id>`)
 * - `scene.tile`             (lock: `scene:<id>/tile`)
 * - `scene.fixSeam`          (lock: `scene:<id>/tile`)
 * - `scene.autotile`         (lock: `scene:<id>/autotile`)
 * - `scene.decomposeLayers`  (lock: `scene:<id>/layers`)
 * - `scene.resplitLayer`     (lock: `scene:<id>/layers/<layerId>`)
 * - `scene.relight`          (lock: `scene:<id>/layers` or `scene:<id>/layers/<layerId>`)
 * - `scene.extractObjects`   (lock: `scene:<id>/objects`)
 *
 * Every job runs in game scope (`games/<gameId>/_jobs/`), enforces `SCENE_STEPS` gating,
 * pins input version IDs / uploadIds in `prepare`, uses stable `callLabel`s for `$0`
 * `interactionId` resume and remote `interactions.cancel`, archives old layers as an
 * atomic `layers` batch before re-decomposition (Bug #1), and persists relight results
 * per-layer incrementally so partial failures keep succeeded layers and retry only failed
 * layers via `narrowToItems` (Bug #2).
 */

import fs from 'node:fs'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, SCENE_STEPS } from '../../../shared/pipelines.js'
import {
  normalizeStyleCapabilities,
  stylePackToLegacyCharacterStyle,
  type GameProject,
  type GeminiImageSize,
  type ModelSettings,
  type SceneAspectRatio,
  type SceneAutoTileMode,
  type SceneDecompositionPlan,
  type SceneLayerPlanItem,
  type StyleCapabilities,
  type StylePack,
} from '../../../shared/types.js'
import { estimateImageCostUsd, IMAGE_MODEL, resolveModelSettings } from '../../config.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  formatGeminiError,
  isGeminiQuotaOrCapacityError,
  parseDataUrl,
  runGeminiBatch,
  toDataUrl,
} from '../../services/geminiClient.js'
import {
  generateRelightMaps,
  type RelightMapKind,
  type RelightMapsAuditIssue,
  type RelightMapsAuditReport,
} from '../../services/relightDirector.js'
import {
  buildFallbackScenePlan,
  editMasterScene,
  evaluateSceneLayersAudit,
  extractSceneProp,
  extractScenePropsBatchSheet,
  extractSingleSceneLayer,
  generateMasterScene,
  generateSceneAutoTile,
  generateScenePartSegMap,
  generateSeamlessGroundTile,
  mendSeamlessTileSeam,
  normalizeSceneDecompositionPlan,
  planSceneLayerDecomposition,
  type DecomposedSceneLayerOutput,
} from '../../services/sceneDirector.js'
import {
  applyOpticalAnchoringToSceneLayers,
  applySafeSemanticGateToSceneLayers,
  decodePngBuffer,
  measurePngAlphaStats,
  measureSeamlessTileScore,
  type TileRollAxis,
} from '../../services/sceneLayerMetrics.js'
import type { StylePackGenerationContext } from '../../services/spriteGenerator.js'
import { compactReferencePngBase64 } from '../../services/templateRenderer.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
} from '../../storage/gameProjectStore.js'
import {
  SCENE_MASTER_SLOT,
  SCENE_RELIGHT_MASTER_LAYER_ID,
  SCENE_TILE_SLOT,
  sanitizeSceneLayerId,
  sceneLayerSlot,
  type SaveLayersBatchEntry,
  type SceneRelightAuditReport,
  type SceneStore,
  type SceneView,
} from '../../storage/sceneStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../../storage/stylePackStore.js'
import { isAbortError } from '../jobContext.js'
import { defineJobKind, jobEngine, type JobEngine } from '../jobEngine.js'

const sceneIdSchema = z.string().trim().min(1, '缺少场景 ID。').max(64)
const layerIdSchema = z.string().trim().min(1, '缺少目标图层 ID。').max(64)
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const sceneAspectRatioSchema = z.enum(['16:9', '1:1'])
const sceneAutoTileModeSchema = z.enum(['island_3x3', 'platform_3tile'])
const tileRollAxisSchema = z.enum(['both', 'x', 'y'])
const imageSizeSchema = z.enum(['1K', '2K', '4K'])
const relightMoodInputSchema = z.enum(['pbr', 'off', 'golden', 'candle', 'moon'])

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: imageSizeSchema.optional(),
    batchImageSize: imageSizeSchema.optional(),
  })
  .optional()

/** Canonical 6 observable stage keys for `scene.decomposeLayers` */
export const SCENE_DECOMPOSE_STAGE_ITEMS = [
  { key: 'stage:plan', stage: 'plan', label: '1/6 规划：景深与互斥清单' },
  { key: 'stage:part_seg', stage: 'part_seg', label: '2/6 部件分割：语义分区图' },
  { key: 'stage:layers', stage: 'layers', label: '3/6 各图层：逐层透明提取' },
  { key: 'stage:semantic_gate', stage: 'semantic_gate', label: '4/6 语义门控：溢出裁剪' },
  { key: 'stage:optical_anchor', stage: 'optical_anchor', label: '5/6 光学对位：色漂像素锚定' },
  { key: 'stage:audit', stage: 'audit', label: '6/6 审计：重叠体检与可读性评估' },
] as const

export type SceneDecomposeStageItemKey = (typeof SCENE_DECOMPOSE_STAGE_ITEMS)[number]['key']

export interface ResolvedSceneJobGameContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  sceneStore: SceneStore
}

export interface SceneJobServices {
  generateMasterScene: typeof generateMasterScene
  editMasterScene: typeof editMasterScene
  generateSeamlessGroundTile: typeof generateSeamlessGroundTile
  mendSeamlessTileSeam: typeof mendSeamlessTileSeam
  generateSceneAutoTile: typeof generateSceneAutoTile
  planSceneLayerDecomposition: typeof planSceneLayerDecomposition
  generateScenePartSegMap: typeof generateScenePartSegMap
  extractSingleSceneLayer: typeof extractSingleSceneLayer
  evaluateSceneLayersAudit: typeof evaluateSceneLayersAudit
  generateRelightMaps: typeof generateRelightMaps
  extractSceneProp: typeof extractSceneProp
  extractScenePropsBatchSheet: typeof extractScenePropsBatchSheet
}

export interface SceneJobsDeps {
  resolveGameContext?: (gameId: string) => ResolvedSceneJobGameContext
  uploadOptions?: UploadStorageOptions
  services?: Partial<SceneJobServices>
}

const DEFAULT_SERVICES: SceneJobServices = {
  generateMasterScene,
  editMasterScene,
  generateSeamlessGroundTile,
  mendSeamlessTileSeam,
  generateSceneAutoTile,
  planSceneLayerDecomposition,
  generateScenePartSegMap,
  extractSingleSceneLayer,
  evaluateSceneLayersAudit,
  generateRelightMaps,
  extractSceneProp,
  extractScenePropsBatchSheet,
}

function defaultResolveGameContext(gameId: string): ResolvedSceneJobGameContext {
  const game = loadGameProject(gameId)
  if (!game) {
    throw new Error(`游戏项目 "${gameId}" 不存在。`)
  }
  const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
  if (!stylePack) {
    throw new Error(`游戏项目「${game.name}」绑定的风格包 "${game.stylePackId}" 缺失。`)
  }
  const capabilities = normalizeStyleCapabilities(
    stylePack.fusion.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const anchorDataUrl =
    readStyleAnchorDataUrl(stylePack.id, 'scene_tile') ??
    readStyleAnchorDataUrl(stylePack.id, 'neutral_char')
  const stores = getGameScopedStores(game.id)
  return {
    gameId: game.id,
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    sceneStore: stores.scenes,
  }
}

function requireGameScope(scope: JobScope): string {
  if (scope.kind !== 'game' || !scope.gameId) {
    throw new Error('场景任务必须在具体游戏项目作用域内运行。')
  }
  return scope.gameId
}

function requireSceneView(sceneStore: SceneStore, sceneId: string): SceneView {
  const view = sceneStore.getView(sceneId)
  if (!view) {
    throw new Error(`场景 "${sceneId}" 不存在。`)
  }
  return view
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  return Buffer.from(parseDataUrl(dataUrl).data, 'base64')
}

function inferImageMimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

function assertUploadExists(
  scope: JobScope,
  uploadId: string | null | undefined,
  uploadOptions: UploadStorageOptions | undefined,
  label: string
): void {
  if (!uploadId) return
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到${label}上传文件 "${uploadId}"，请重新上传后再试。`)
  }
}

function readUploadAsDataUrl(
  scope: JobScope,
  uploadId: string | null | undefined,
  uploadOptions?: UploadStorageOptions
): string | null {
  if (!uploadId) return null
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到上传文件 "${uploadId}"，请重新上传后再试。`)
  }
  const buf = fs.readFileSync(filePath)
  return toDataUrl(buf.toString('base64'), inferImageMimeFromPath(filePath))
}

function readSceneVersionImageDataUrl(
  sceneStore: SceneStore,
  sceneId: string,
  versionId: string | null | undefined,
  fallbackSlot: Parameters<SceneStore['readActiveFileBuffer']>[1],
  fileKey = 'image'
): { dataUrl: string; buffer: Buffer; versionId: string } | null {
  if (versionId) {
    const vStore = sceneStore.getVersionStore(sceneId)
    const entry = vStore?.get(versionId)
    if (entry) {
      const rel = entry.files[fileKey] || entry.files.image || Object.values(entry.files)[0]
      if (rel) {
        const read = sceneStore.resolveVersionFileBuffer(sceneId, entry.id, rel)
        if (read) {
          return {
            versionId: entry.id,
            buffer: read.buffer,
            dataUrl: toDataUrl(read.buffer.toString('base64'), read.mimeType),
          }
        }
      }
    }
  }
  const active = sceneStore.readActiveFileBuffer(sceneId, fallbackSlot, fileKey)
  if (!active) return null
  return {
    versionId: active.versionId,
    buffer: active.buffer,
    dataUrl: toDataUrl(active.buffer.toString('base64'), active.mimeType),
  }
}

function isResumedInteraction(
  prevId: string | undefined,
  returnedId: string | undefined
): boolean {
  return Boolean(prevId && returnedId && prevId === returnedId)
}

function buildPlanLayersFromScene(scene: SceneView): SceneLayerPlanItem[] {
  if (scene.decompositionPlan?.layers?.length) {
    return scene.decompositionPlan.layers
  }
  return scene.layers.map((l, idx) => ({
    id: l.id,
    index: l.index ?? idx,
    label: l.label,
    role: l.role,
    isOpaque: l.isOpaque,
    parallaxSpeed: l.parallaxSpeed,
    inFrontOfCharacter: l.inFrontOfCharacter,
    keepObjects: l.keepObjects?.length ? l.keepObjects : [l.label],
    removeObjects: l.removeObjects || [],
    inpaintHint:
      l.inpaintHint ||
      (l.isOpaque
        ? 'Seamlessly inpaint continuous background surface behind all removed objects.'
        : 'Keep crisp transparent alpha everywhere outside kept objects.'),
    semanticColorHex: l.semanticColorHex,
  }))
}

function aggregateRelightAudits(
  layerAudits: Array<{ layerLabel: string; audit: RelightMapsAuditReport }>
): SceneRelightAuditReport | null {
  if (layerAudits.length === 0) return null
  if (layerAudits.length === 1) return layerAudits[0].audit

  const avg = (vals: number[]) =>
    Math.round(vals.reduce((sum, v) => sum + v, 0) / Math.max(1, vals.length))
  const normalQualityScore = avg(layerAudits.map((a) => a.audit.normalQualityScore))
  const depthConsistencyScore = avg(layerAudits.map((a) => a.audit.depthConsistencyScore))
  const metalnessAccuracyScore = avg(layerAudits.map((a) => a.audit.metalnessAccuracyScore))
  const overallScore = avg(layerAudits.map((a) => a.audit.overallScore))
  const issues: RelightMapsAuditIssue[] = []
  const suggestions = new Set<string>()
  for (const { layerLabel, audit } of layerAudits) {
    for (const iss of audit.issues) {
      issues.push({
        ...iss,
        message: `[${layerLabel}] ${iss.message}`,
      })
    }
    for (const s of audit.suggestions) {
      suggestions.add(s)
    }
  }
  const passed = layerAudits.every((a) => a.audit.passed)
  return {
    passed,
    normalQualityScore,
    depthConsistencyScore,
    metalnessAccuracyScore,
    overallScore,
    summary: passed
      ? `已完成 ${layerAudits.length} 层重光照 PBR 贴图体检（综合 ${overallScore} 分）。`
      : `已完成 ${layerAudits.length} 层重光照体检（综合 ${overallScore} 分），部分层存在告警建议查看明细。`,
    issues: issues.slice(0, 12),
    suggestions: Array.from(suggestions).slice(0, 6),
    auditedAt: new Date().toISOString(),
  }
}

// ============================================================================
// Factory for All 8 Scene Job Kinds
// ============================================================================

export function createSceneJobKinds(deps: SceneJobsDeps = {}) {
  const resolveGame = deps.resolveGameContext ?? defaultResolveGameContext
  const uploadOptions = deps.uploadOptions
  const svc: SceneJobServices = { ...DEFAULT_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. scene.master (lock: `scene:<id>`)
  // --------------------------------------------------------------------------
  const masterInputSchema = z.object({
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

  interface MasterPrepared {
    sceneId: string
    mode: 'generate' | 'edit'
    prompt: string
    editInstruction?: string
    aspectRatio: SceneAspectRatio
    sceneHeightHeroes?: number
    referenceUploadId: string | null
    maskUploadId: string | null
    markupUploadId: string | null
    pinnedBaseVersionId: string | null
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const masterJob = defineJobKind<z.infer<typeof masterInputSchema>, MasterPrepared>({
    kind: 'scene.master',
    step: 'master',
    input: masterInputSchema,
    locks: (input) => [`scene:${input.sceneId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'master')

      const isEdit =
        input.mode === 'edit' ||
        Boolean(input.editInstruction?.trim() || input.maskUploadId || input.markupUploadId)
      const effectiveMode: 'generate' | 'edit' = isEdit ? 'edit' : 'generate'
      const finalAspect: SceneAspectRatio = input.aspectRatio || scene.aspectRatio || '16:9'

      let pinnedBaseVersionId: string | null = null
      let finalPrompt = (input.prompt ?? scene.masterPrompt ?? '').trim()
      let editInstruction: string | undefined

      if (effectiveMode === 'edit') {
        const baseImg = readSceneVersionImageDataUrl(
          ctx.sceneStore,
          scene.id,
          input.baseVersionId,
          SCENE_MASTER_SLOT
        )
        if (!baseImg) {
          throw new Error('请先生成或上传场景定调图，再执行局部编辑。')
        }
        pinnedBaseVersionId = baseImg.versionId
        editInstruction = (input.editInstruction ?? input.prompt ?? '').trim()
        if (!editInstruction) {
          throw new Error('请填写场景局部修改指令。')
        }
        assertUploadExists(scope, input.maskUploadId, uploadOptions, '遮罩 Mask')
        assertUploadExists(scope, input.markupUploadId, uploadOptions, '红笔标注')
      } else {
        if (!finalPrompt) {
          throw new Error('请输入场景整体画面描述。')
        }
        assertUploadExists(scope, input.referenceUploadId, uploadOptions, '参考图')
      }

      return {
        title:
          effectiveMode === 'edit'
            ? `局部编辑场景定调图：${scene.name}`
            : `生成场景定调图：${scene.name}`,
        target: { workshop: 'scene', assetId: scene.id, step: 'master', slot: SCENE_MASTER_SLOT },
        input: {
          sceneId: scene.id,
          mode: effectiveMode,
          prompt: finalPrompt,
          editInstruction,
          aspectRatio: finalAspect,
          sceneHeightHeroes: input.sceneHeightHeroes ?? scene.sceneHeightHeroes,
          referenceUploadId: input.referenceUploadId ?? null,
          maskUploadId: input.maskUploadId ?? null,
          markupUploadId: input.markupUploadId ?? null,
          pinnedBaseVersionId,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [
          {
            key: 'master',
            label:
              effectiveMode === 'edit'
                ? `局部编辑定调图「${scene.name}」`
                : `生成场景定调图「${scene.name}」`,
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)

      await helpers.runItem('master', async (itemCtx) => {
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size = input.imageSize || settings.imageSize || '1K'

        if (input.mode === 'edit') {
          itemCtx.setProgress(`正在局部编辑场景定调图「${scene.name}」…`)
          const baseImg = readSceneVersionImageDataUrl(
            ctx.sceneStore,
            scene.id,
            input.pinnedBaseVersionId,
            SCENE_MASTER_SLOT
          )
          if (!baseImg) {
            throw new Error('原场景定调图版本缺失，无法执行局部编辑。')
          }
          const maskDataUrl = readUploadAsDataUrl(helpers.scope, input.maskUploadId, uploadOptions)
          const markupDataUrl = readUploadAsDataUrl(
            helpers.scope,
            input.markupUploadId,
            uploadOptions
          )
          const callLabel = 'master-edit'
          const prevId = itemCtx.getRecordedInteraction(callLabel)
          const result = await svc.editMasterScene({
            currentMasterDataUrl: baseImg.dataUrl,
            editInstruction: input.editInstruction || input.prompt,
            aspectRatio: input.aspectRatio,
            stylePack: ctx.stylePack,
            imageSize: size,
            maskDataUrl,
            markupDataUrl,
            signal: itemCtx.signal,
            callLabel,
          })
          if (!isResumedInteraction(prevId, result.interactionId)) {
            itemCtx.addCost(result.estimatedCostUsd)
          }
          if (helpers.isCancelled() || itemCtx.signal.aborted) return

          const saved = ctx.sceneStore.saveMasterVersion(scene.id, {
            pngBuffer: dataUrlToBuffer(result.imageDataUrl),
            aspectRatio: input.aspectRatio,
            label: maskDataUrl
              ? `遮罩微调 · ${(input.editInstruction || '').slice(0, 20)}`
              : `局部微调 · ${(input.editInstruction || '').slice(0, 20)}`,
            jobId: helpers.job.id,
            interactionId: result.interactionId,
            extraMeta: { editInstruction: input.editInstruction },
          })
          itemCtx.setVersionId(saved.version.id)
          return
        }

        itemCtx.setProgress(`正在生成场景定调图「${scene.name}」…`)
        const referenceImageDataUrl = readUploadAsDataUrl(
          helpers.scope,
          input.referenceUploadId,
          uploadOptions
        )
        const callLabel = 'master-image'
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generateMasterScene({
          prompt: input.prompt,
          aspectRatio: input.aspectRatio,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          referenceImageDataUrl,
          sceneHeightHeroes: input.sceneHeightHeroes,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          fallbackPerspective: ctx.stylePack.techSpecs.perspective,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.sceneStore.saveMasterVersion(scene.id, {
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          masterPrompt: input.prompt,
          aspectRatio: input.aspectRatio,
          label: `定调图 · ${input.aspectRatio}`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 2. scene.tile (lock: `scene:<id>/tile`)
  // --------------------------------------------------------------------------
  const tileInputSchema = z.object({
    sceneId: sceneIdSchema,
    prompt: z.string().max(1500).optional(),
    matchMasterScene: z.boolean().optional(),
    masterVersionId: optionalVersionIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface TilePrepared {
    sceneId: string
    prompt: string
    matchMasterScene: boolean
    pinnedMasterVersionId: string | null
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const tileJob = defineJobKind<z.infer<typeof tileInputSchema>, TilePrepared>({
    kind: 'scene.tile',
    step: 'master',
    input: tileInputSchema,
    locks: (input) => [`scene:${input.sceneId}/tile`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'master')

      const finalPrompt = (input.prompt ?? scene.tilePrompt ?? '').trim()
      if (!finalPrompt) {
        throw new Error('请输入无缝地面贴图材质描述。')
      }
      const matchMasterScene = input.matchMasterScene !== false
      const pinnedMasterVersionId = matchMasterScene
        ? (input.masterVersionId ?? scene.activeMasterVersionId ?? null)
        : null

      return {
        title: `生成无缝地砖：${scene.name}`,
        target: { workshop: 'scene', assetId: scene.id, step: 'master', slot: SCENE_TILE_SLOT },
        input: {
          sceneId: scene.id,
          prompt: finalPrompt,
          matchMasterScene,
          pinnedMasterVersionId,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [{ key: 'tile', label: `生成无缝地砖「${scene.name}」` }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)

      await helpers.runItem('tile', async (itemCtx) => {
        itemCtx.setProgress(`正在生成无缝地砖「${scene.name}」…`)
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size = input.imageSize || settings.imageSize || '1K'
        const masterImg = input.matchMasterScene
          ? readSceneVersionImageDataUrl(
              ctx.sceneStore,
              scene.id,
              input.pinnedMasterVersionId,
              SCENE_MASTER_SLOT
            )
          : null

        const callLabel = 'tile-image'
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generateSeamlessGroundTile({
          prompt: input.prompt,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          masterSceneDataUrl: masterImg?.dataUrl ?? null,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          fallbackPerspective: ctx.stylePack.techSpecs.perspective,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const tileBuf = dataUrlToBuffer(result.imageDataUrl)
        const tileSeamMetrics = measureSeamlessTileScore(tileBuf)
        const saved = ctx.sceneStore.saveTileVersion(scene.id, {
          pngBuffer: tileBuf,
          tilePrompt: input.prompt,
          tileSeamMetrics,
          label: `无缝地砖（接缝 ${tileSeamMetrics.overallScore}）`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 3. scene.fixSeam (lock: `scene:<id>/tile`)
  // --------------------------------------------------------------------------
  const fixSeamInputSchema = z.object({
    sceneId: sceneIdSchema,
    axis: tileRollAxisSchema.optional(),
    tileVersionId: optionalVersionIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface FixSeamPrepared {
    sceneId: string
    axis: TileRollAxis
    pinnedTileVersionId: string
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const fixSeamJob = defineJobKind<z.infer<typeof fixSeamInputSchema>, FixSeamPrepared>({
    kind: 'scene.fixSeam',
    step: 'master',
    input: fixSeamInputSchema,
    locks: (input) => [`scene:${input.sceneId}/tile`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'master')

      const tileImg = readSceneVersionImageDataUrl(
        ctx.sceneStore,
        scene.id,
        input.tileVersionId,
        SCENE_TILE_SLOT
      )
      if (!tileImg) {
        throw new Error('当前场景尚未生成无缝地砖，无法执行半格修缝。')
      }
      const axis: TileRollAxis = input.axis || 'both'

      return {
        title: `地砖半格修缝：${scene.name}`,
        target: { workshop: 'scene', assetId: scene.id, step: 'master', slot: SCENE_TILE_SLOT },
        input: {
          sceneId: scene.id,
          axis,
          pinnedTileVersionId: tileImg.versionId,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [{ key: 'fix-seam', label: `地砖半格修缝（${axis}）` }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)

      await helpers.runItem('fix-seam', async (itemCtx) => {
        itemCtx.setProgress(`正在执行地砖半格修缝（${input.axis}）…`)
        const tileImg = readSceneVersionImageDataUrl(
          ctx.sceneStore,
          scene.id,
          input.pinnedTileVersionId,
          SCENE_TILE_SLOT
        )
        if (!tileImg) {
          throw new Error('地砖源文件缺失，无法执行半格修缝。')
        }
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size = input.imageSize || settings.imageSize || '1K'

        const callLabel = `fix-seam-${input.axis}`
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.mendSeamlessTileSeam({
          tileDataUrl: tileImg.dataUrl,
          axis: input.axis,
          stylePack: ctx.stylePack,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.sceneStore.saveTileVersion(scene.id, {
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          tileSeamMetrics: result.afterMetrics,
          label: `半格修缝（${result.beforeMetrics.overallScore} → ${result.afterMetrics.overallScore}）`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
          extraMeta: {
            axis: input.axis,
            beforeMetrics: result.beforeMetrics,
            afterMetrics: result.afterMetrics,
          },
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 4. scene.autotile (lock: `scene:<id>/autotile`)
  // --------------------------------------------------------------------------
  const autotileInputSchema = z.object({
    sceneId: sceneIdSchema,
    mode: sceneAutoTileModeSchema.default('island_3x3'),
    prompt: z.string().max(1500).optional(),
    matchMasterScene: z.boolean().optional(),
    masterVersionId: optionalVersionIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface AutotilePrepared {
    sceneId: string
    mode: SceneAutoTileMode
    prompt: string
    matchMasterScene: boolean
    pinnedMasterVersionId: string | null
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const autotileJob = defineJobKind<z.infer<typeof autotileInputSchema>, AutotilePrepared>({
    kind: 'scene.autotile',
    step: 'master',
    input: autotileInputSchema,
    locks: (input) => [`scene:${input.sceneId}/autotile`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'master')

      const safeMode: SceneAutoTileMode =
        input.mode === 'platform_3tile' ? 'platform_3tile' : 'island_3x3'
      const finalPrompt = (input.prompt ?? scene.tilePrompt ?? scene.masterPrompt ?? '').trim()
      if (!finalPrompt) {
        throw new Error('请输入自动砖块或横版平台的地形材质描述。')
      }
      const matchMasterScene = input.matchMasterScene !== false
      const pinnedMasterVersionId = matchMasterScene
        ? (input.masterVersionId ?? scene.activeMasterVersionId ?? null)
        : null
      const modeLabel = safeMode === 'platform_3tile' ? '横版 3 砖平台' : '3×3 岛屿自动砖'

      return {
        title: `生成${modeLabel}：${scene.name}`,
        target: {
          workshop: 'scene',
          assetId: scene.id,
          step: 'master',
          slot: `autotile:${safeMode}`,
        },
        input: {
          sceneId: scene.id,
          mode: safeMode,
          prompt: finalPrompt,
          matchMasterScene,
          pinnedMasterVersionId,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [{ key: `autotile:${safeMode}`, label: `生成${modeLabel}` }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)

      await helpers.runItem(`autotile:${input.mode}`, async (itemCtx) => {
        itemCtx.setProgress(
          input.mode === 'platform_3tile'
            ? '正在生成横版 3 砖平台自动砖…'
            : '正在生成 3×3 岛屿自动砖…'
        )
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size = input.imageSize || settings.imageSize || '1K'
        const masterImg = input.matchMasterScene
          ? readSceneVersionImageDataUrl(
              ctx.sceneStore,
              scene.id,
              input.pinnedMasterVersionId,
              SCENE_MASTER_SLOT
            )
          : null

        const callLabel = `autotile-${input.mode}`
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generateSceneAutoTile({
          prompt: input.prompt,
          mode: input.mode,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          masterSceneDataUrl: masterImg?.dataUrl ?? null,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          fallbackPerspective: ctx.stylePack.techSpecs.perspective,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.sceneStore.saveAutoTileVersion(scene.id, {
          mode: input.mode,
          prompt: input.prompt,
          cols: result.cols,
          rows: result.rows,
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          label:
            input.mode === 'platform_3tile'
              ? `横版 3 砖平台（${result.cols}×${result.rows}）`
              : `3×3 岛屿自动砖（${result.cols}×${result.rows}）`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
          extraMeta: { aligned: Boolean(result.aligned) },
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 5. scene.decomposeLayers (lock: `scene:<id>/layers`)
  //    - 6 observable stages via distinct JobItems + reportProgress
  //    - Bug #1 fix: archives existing layers into a `layers` batch BEFORE writing new layers
  // --------------------------------------------------------------------------
  const decomposeLayersInputSchema = z.object({
    sceneId: sceneIdSchema,
    layerCount: z.union([z.literal('auto'), z.number().int().min(3).max(5)]).optional(),
    skipPartSeg: z.boolean().optional(),
    skipVisionAudit: z.boolean().optional(),
    masterVersionId: optionalVersionIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface DecomposeLayersPrepared {
    sceneId: string
    pinnedMasterVersionId: string
    layerCount: number | 'auto'
    skipPartSeg: boolean
    skipVisionAudit: boolean
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
    stagesToRun: SceneDecomposeStageItemKey[]
  }

  const decomposeLayersJob = defineJobKind<
    z.infer<typeof decomposeLayersInputSchema>,
    DecomposeLayersPrepared
  >({
    kind: 'scene.decomposeLayers',
    step: 'layers',
    input: decomposeLayersInputSchema,
    locks: (input) => [`scene:${input.sceneId}/layers`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'layers')

      const masterImg = readSceneVersionImageDataUrl(
        ctx.sceneStore,
        scene.id,
        input.masterVersionId,
        SCENE_MASTER_SLOT
      )
      if (!masterImg) {
        throw new Error('请先在第 1 步生成「整张场景定调图」，再执行一键多图层拆解。')
      }

      return {
        title: `场景多图层拆解：${scene.name}`,
        target: { workshop: 'scene', assetId: scene.id, step: 'layers', slot: 'layers' },
        input: {
          sceneId: scene.id,
          pinnedMasterVersionId: masterImg.versionId,
          layerCount: input.layerCount ?? 'auto',
          skipPartSeg: Boolean(input.skipPartSeg),
          skipVisionAudit: Boolean(input.skipVisionAudit),
          imageSize: input.imageSize,
          models: input.models,
          stagesToRun: SCENE_DECOMPOSE_STAGE_ITEMS.map((s) => s.key),
        },
        items: SCENE_DECOMPOSE_STAGE_ITEMS.map((s) => ({
          key: s.key,
          label: s.label,
        })),
      }
    },
    narrowToItems: (input, itemKeys) => {
      const wanted = new Set(itemKeys)
      const filtered = SCENE_DECOMPOSE_STAGE_ITEMS.map((s) => s.key).filter((k) => wanted.has(k))
      return {
        ...input,
        stagesToRun:
          filtered.length > 0 ? filtered : SCENE_DECOMPOSE_STAGE_ITEMS.map((s) => s.key),
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
      const imageSize = input.imageSize || settings.imageSize || '1K'

      const masterImg = readSceneVersionImageDataUrl(
        ctx.sceneStore,
        scene.id,
        input.pinnedMasterVersionId,
        SCENE_MASTER_SLOT
      )
      if (!masterImg) {
        throw new Error('场景定调图文件缺失，无法执行多图层拆解。')
      }

      const stageSet = new Set(input.stagesToRun)

      // Bug #1 Hard Requirement: BEFORE modifying or writing any new layers during re-decomposition,
      // preserve the entire existing layer stack as an atomic `layers` batch version!
      // Only archive when starting from stage:plan so retries of later stages don't create duplicate batches.
      if (stageSet.has('stage:plan') && scene.layers.length > 0) {
        ctx.sceneStore.archiveCurrentLayersAsBatch(scene.id, {
          label: `重拆前旧图层归档（${scene.layers.length} 层）`,
          jobId: helpers.job.id,
        })
      }

      // Pre-compact Master Scene ONCE for Stage 2 & all parallel layer extractions
      const rawMaster = parseDataUrl(masterImg.dataUrl)
      const precompactedMaster = await compactReferencePngBase64(
        rawMaster.data,
        rawMaster.mime_type,
        768
      )

      // ------------------------------------------------------------------
      // Stage 1/6: 规划 (Vision Depth & Mutually-Exclusive Inventory Plan)
      // ------------------------------------------------------------------
      let plan: SceneDecompositionPlan | null = null
      if (stageSet.has('stage:plan')) {
        plan =
          (await helpers.runItem('stage:plan', async (itemCtx) => {
            itemCtx.setProgress('阶段 1/6 规划：正在分析场景物理景深与互斥物件清单…')
            try {
              const planned = await svc.planSceneLayerDecomposition({
                masterSceneDataUrl: masterImg.dataUrl,
                layerCount: input.layerCount,
                settings,
                signal: itemCtx.signal,
              })
              itemCtx.addCost(planned.estimatedCostUsd)
              itemCtx.setProgress(
                `阶段 1/6 规划完成：共 ${planned.plan.layerCount} 层（${planned.plan.layers.map((l) => l.label).join(' / ')}）`
              )
              return planned.plan
            } catch (err) {
              if (itemCtx.signal.aborted || isAbortError(err)) {
                throw err
              }
              const errText = err instanceof Error ? err.message : String(err)
              const isFatal =
                isGeminiQuotaOrCapacityError(err) ||
                errText.includes('CONNECT_TIMEOUT') ||
                errText.includes('PROXY_CONNECT') ||
                errText.includes('ECONNREFUSED') ||
                errText.includes('401') ||
                errText.includes('403') ||
                errText.includes('API_KEY_INVALID')
              if (isFatal) {
                throw err
              }
              console.warn('[sceneJobs] Stage 1 plan fallback used:', formatGeminiError(err))
              const fallback = buildFallbackScenePlan(
                typeof input.layerCount === 'number' ? input.layerCount : 4
              )
              itemCtx.setProgress(`阶段 1/6 规划完成（使用默认 ${fallback.layerCount} 层景深方案）`)
              return fallback
            }
          })) ?? null
      } else if (scene.decompositionPlan && scene.decompositionPlan.layers.length >= 2) {
        plan = normalizeSceneDecompositionPlan(
          scene.decompositionPlan,
          scene.decompositionPlan.layers.length
        )
      } else {
        plan = buildFallbackScenePlan(typeof input.layerCount === 'number' ? input.layerCount : 4)
      }

      if (!plan || helpers.isCancelled() || helpers.signal.aborted) return

      // ------------------------------------------------------------------
      // Stage 2/6: 部件分割 (Pixel-Aligned Flat-Color `part_seg` Map)
      // ------------------------------------------------------------------
      let partSegPngBuffer: Buffer | null = null
      let precompactedPartSeg: { data: string; mime_type: string } | null = null

      if (stageSet.has('stage:part_seg')) {
        const segResult = await helpers.runItem('stage:part_seg', async (itemCtx) => {
          if (input.skipPartSeg) {
            itemCtx.setProgress('阶段 2/6 部件分割：已跳过语义分区图生成')
            return null
          }
          itemCtx.setProgress('阶段 2/6 部件分割：正在生成像素对齐语义分区图 (part_seg)…')
          try {
            const callLabel = 'part-seg'
            const prevId = itemCtx.getRecordedInteraction(callLabel)
            const segRes = await svc.generateScenePartSegMap({
              masterSceneDataUrl: masterImg.dataUrl,
              aspectRatio: scene.aspectRatio,
              plan: plan!,
              precompactedMaster,
              signal: itemCtx.signal,
              callLabel,
            })
            if (!isResumedInteraction(prevId, segRes.interactionId)) {
              itemCtx.addCost(segRes.estimatedCostUsd)
            }
            itemCtx.setProgress('阶段 2/6 部件分割完成：已生成语义分区引导图')
            return segRes.pngBuffer
          } catch (segErr) {
            if (
              itemCtx.signal.aborted ||
              isAbortError(segErr) ||
              isGeminiQuotaOrCapacityError(segErr)
            ) {
              throw segErr
            }
            console.warn(
              '[sceneJobs] Stage 2 part_seg skipped (non-fatal):',
              formatGeminiError(segErr)
            )
            itemCtx.setProgress('阶段 2/6 部件分割：分区图跳过，直接进入逐层提取')
            return null
          }
        })
        if (segResult) {
          partSegPngBuffer = segResult
          precompactedPartSeg = await compactReferencePngBase64(
            segResult.toString('base64'),
            'image/png',
            768
          )
        }
      } else {
        const existingSeg = ctx.sceneStore.readDiagnosticFileBuffer(scene.id, 'partSeg')
        if (existingSeg) {
          partSegPngBuffer = existingSeg.buffer
          precompactedPartSeg = await compactReferencePngBase64(
            existingSeg.buffer.toString('base64'),
            'image/png',
            768
          )
        }
      }

      if (helpers.isCancelled() || helpers.signal.aborted) return

      // ------------------------------------------------------------------
      // Stage 3/6: 各图层 (L-017 Per-Layer Dedicated Extraction)
      // ------------------------------------------------------------------
      let extractedLayers: Array<DecomposedSceneLayerOutput & { interactionId?: string }> = []
      let abortedByQuota = false

      if (stageSet.has('stage:layers')) {
        const layerStageResult = await helpers.runItem('stage:layers', async (itemCtx) => {
          const total = plan!.layers.length
          itemCtx.setProgress(`阶段 3/6 各图层：正在逐层提取 0/${total} 个独立图层…`)
          let completed = 0

          const batch = await runGeminiBatch(plan!.layers, async (layerPlan) => {
            const callLabel = `layer-${layerPlan.id}`
            const prevId = itemCtx.getRecordedInteraction(callLabel)
            const res = await svc.extractSingleSceneLayer({
              masterSceneDataUrl: masterImg.dataUrl,
              aspectRatio: scene.aspectRatio,
              layer: layerPlan,
              allLayers: plan!.layers,
              stylePack: ctx.stylePack,
              imageSize,
              precompactedMaster,
              precompactedPartSeg,
              signal: itemCtx.signal,
              callLabel,
            })
            if (!isResumedInteraction(prevId, res.interactionId)) {
              itemCtx.addCost(res.estimatedCostUsd)
            }
            completed++
            itemCtx.setProgress(
              `阶段 3/6 各图层：已完成 ${completed}/${total}（${layerPlan.label}）`
            )
            return res
          })

          const abortFail = batch.failed.find((f) => isAbortError(f.error))
          if (itemCtx.signal.aborted && abortFail) {
            throw abortFail.error
          }

          const outLayers: Array<DecomposedSceneLayerOutput & { interactionId?: string }> =
            batch.succeeded.map((ok) => {
              const lp = ok.item
              return {
                id: lp.id,
                index: lp.index,
                label: lp.label,
                role: lp.role,
                isOpaque: lp.isOpaque,
                transparentRatio: ok.value.transparentRatio,
                parallaxSpeed: lp.parallaxSpeed,
                inFrontOfCharacter: lp.inFrontOfCharacter,
                keepObjects: lp.keepObjects,
                removeObjects: lp.removeObjects,
                inpaintHint: lp.inpaintHint,
                semanticColorHex: lp.semanticColorHex,
                imageDataUrl: ok.value.imageDataUrl,
                interactionId: ok.value.interactionId,
              }
            })

          if (outLayers.length === 0) {
            throw new Error(
              batch.failed[0]?.message || '多图层拆解失败：模型未返回任何图层图像。'
            )
          }

          if (batch.failed.length > 0 || batch.skipped.length > 0) {
            itemCtx.setProgress(
              `阶段 3/6 各图层：成功 ${outLayers.length}/${total} 层（失败 ${batch.failed.length} / 跳过 ${batch.skipped.length}）`
            )
          } else {
            itemCtx.setProgress(`阶段 3/6 各图层完成：全部 ${outLayers.length} 层提取成功`)
          }

          return { layers: outLayers, abortedByQuota: batch.abortedByQuota }
        })

        if (!layerStageResult) return
        extractedLayers = layerStageResult.layers
        abortedByQuota = layerStageResult.abortedByQuota
      } else {
        // Retry starting after stage:layers: hydrate existing active layers
        const currentScene = requireSceneView(ctx.sceneStore, scene.id)
        for (const l of currentScene.layers) {
          const dataUrl = ctx.sceneStore.readActiveFileDataUrl(scene.id, sceneLayerSlot(l.id))
          if (!dataUrl) continue
          extractedLayers.push({
            id: l.id,
            index: l.index,
            label: l.label,
            role: l.role,
            isOpaque: l.isOpaque,
            transparentRatio: l.transparentRatio,
            parallaxSpeed: l.parallaxSpeed,
            inFrontOfCharacter: l.inFrontOfCharacter,
            keepObjects: l.keepObjects || [],
            removeObjects: l.removeObjects || [],
            inpaintHint: l.inpaintHint || '',
            semanticColorHex: l.semanticColorHex,
            imageDataUrl: dataUrl,
          })
        }
      }

      if (extractedLayers.length === 0 || helpers.isCancelled() || helpers.signal.aborted) return

      // ------------------------------------------------------------------
      // Stage 4/6: 语义门控 ($0 Pure-Node Safe Semantic Gate)
      // ------------------------------------------------------------------
      let semanticGateApplied = false
      let semanticGateTrimmedRatio: number | undefined

      if (stageSet.has('stage:semantic_gate')) {
        await helpers.runItem('stage:semantic_gate', async (itemCtx) => {
          itemCtx.setProgress('阶段 4/6 语义门控：正在执行 $0 语义溢出裁剪…')
          if (partSegPngBuffer && extractedLayers.length >= 2) {
            try {
              const gate = applySafeSemanticGateToSceneLayers({
                partSegPngBuffer,
                layers: extractedLayers.map((l) => ({
                  id: l.id,
                  index: l.index,
                  role: l.role,
                  isOpaque: l.isOpaque,
                  semanticColorHex: l.semanticColorHex,
                  pngBuffer: dataUrlToBuffer(l.imageDataUrl),
                })),
              })
              if (gate.applied) {
                for (const layer of extractedLayers) {
                  const gatedBuf = gate.gatedBuffers.get(layer.id)
                  if (gatedBuf) {
                    layer.imageDataUrl = toDataUrl(gatedBuf.toString('base64'), 'image/png')
                    try {
                      layer.transparentRatio = measurePngAlphaStats(
                        decodePngBuffer(gatedBuf)
                      ).transparentRatio
                    } catch {
                      // Keep prior transparentRatio
                    }
                  }
                }
                semanticGateApplied = true
                semanticGateTrimmedRatio = gate.totalTrimmedRatio
                itemCtx.setProgress(
                  `阶段 4/6 语义门控完成：已裁剪 ${(gate.totalTrimmedRatio * 100).toFixed(1)}% 溢出像素`
                )
                return
              }
            } catch (gateErr) {
              console.warn(
                '[sceneJobs] Stage 4 semantic gate skipped (non-fatal):',
                formatGeminiError(gateErr)
              )
            }
          }
          itemCtx.setProgress('阶段 4/6 语义门控完成（无需额外裁剪）')
        })
      }

      if (helpers.isCancelled() || helpers.signal.aborted) return

      // ------------------------------------------------------------------
      // Stage 5/6: 光学对位 ($0 Pure-Node Optical Anchoring)
      // ------------------------------------------------------------------
      let rawRecompositeDiffRatio: number | null = null
      let opticalAnchoringApplied = false

      if (stageSet.has('stage:optical_anchor')) {
        await helpers.runItem('stage:optical_anchor', async (itemCtx) => {
          itemCtx.setProgress('阶段 5/6 光学对位：正在执行 $0 像素锚定与色漂校准…')
          try {
            const anchored = applyOpticalAnchoringToSceneLayers({
              masterPngBuffer: masterImg.buffer,
              layers: extractedLayers.map((l) => ({
                id: l.id,
                isOpaque: l.isOpaque,
                pngBuffer: dataUrlToBuffer(l.imageDataUrl),
              })),
            })
            rawRecompositeDiffRatio = anchored.rawRecompositeDiffRatio
            for (const layer of extractedLayers) {
              const anchoredBuf = anchored.anchoredBuffers.get(layer.id)
              if (anchoredBuf) {
                layer.imageDataUrl = toDataUrl(anchoredBuf.toString('base64'), 'image/png')
              }
            }
            opticalAnchoringApplied = true
            const note =
              rawRecompositeDiffRatio !== null && anchored.anchoredRecompositeDiffRatio !== null
                ? `（回叠偏差 ${(rawRecompositeDiffRatio * 100).toFixed(1)}% → ${(anchored.anchoredRecompositeDiffRatio * 100).toFixed(1)}%）`
                : ''
            itemCtx.setProgress(`阶段 5/6 光学对位完成${note}`)
          } catch (anchorErr) {
            console.warn(
              '[sceneJobs] Stage 5 optical anchoring skipped (non-fatal):',
              formatGeminiError(anchorErr)
            )
            itemCtx.setProgress('阶段 5/6 光学对位：已跳过')
          }
        })
      }

      if (helpers.isCancelled() || helpers.signal.aborted) return

      // ------------------------------------------------------------------
      // Stage 6/6: 审计 (L-017 Overlap Metrics + 5x Heatmap + Vision QA)
      //            & Atomic Commit to New `layers` Batch
      // ------------------------------------------------------------------
      if (stageSet.has('stage:audit')) {
        await helpers.runItem('stage:audit', async (itemCtx) => {
          itemCtx.setProgress('阶段 6/6 审计：正在执行重叠体检、5×热力图与视觉可读性评估…')
          const qa = await svc.evaluateSceneLayersAudit({
            masterSceneDataUrl: masterImg.dataUrl,
            layers: extractedLayers.map((l) => ({
              id: l.id,
              label: l.label,
              role: l.role,
              isOpaque: l.isOpaque,
              imageDataUrl: l.imageDataUrl,
            })),
            settings,
            skipVisionAudit: input.skipVisionAudit || abortedByQuota,
            rawRecompositeDiffRatio,
            opticalAnchoringApplied,
            semanticGateApplied: semanticGateApplied || undefined,
            semanticGateTrimmedRatio,
            signal: itemCtx.signal,
          })
          if (qa.estimatedCostUsd > 0) {
            itemCtx.addCost(qa.estimatedCostUsd)
          }
          if (helpers.isCancelled() || itemCtx.signal.aborted) return

          const batchEntries: SaveLayersBatchEntry[] = extractedLayers.map((l) => ({
            id: l.id,
            index: l.index,
            label: l.label,
            role: l.role,
            isOpaque: l.isOpaque,
            transparentRatio: l.transparentRatio,
            parallaxSpeed: l.parallaxSpeed,
            inFrontOfCharacter: l.inFrontOfCharacter,
            keepObjects: l.keepObjects,
            removeObjects: l.removeObjects,
            inpaintHint: l.inpaintHint,
            semanticColorHex: l.semanticColorHex,
            pngBuffer: dataUrlToBuffer(l.imageDataUrl),
            interactionId: l.interactionId,
          }))

          const saved = ctx.sceneStore.saveLayersBatch(scene.id, batchEntries, {
            archivePrevious: true,
            label: `场景拆层（${batchEntries.length} 层）`,
            jobId: helpers.job.id,
            decompositionPlan: plan,
            recompositedPngBuffer: qa.recompositedPngBuffer,
            diffHeatmapPngBuffer: qa.diffHeatmapPngBuffer,
            partSegPngBuffer,
            audit: qa.audit,
          })
          itemCtx.setVersionId(saved.batch.id)
          itemCtx.setProgress(
            `阶段 6/6 审计完成：纯净度 ${qa.audit.layerCleanlinessScore} 分 · 已保存 ${batchEntries.length} 层新批次`
          )
        })
      }
    },
  })

  // --------------------------------------------------------------------------
  // 6. scene.resplitLayer (lock: `scene:<id>/layers/<layerId>`)
  // --------------------------------------------------------------------------
  const resplitLayerInputSchema = z.object({
    sceneId: sceneIdSchema,
    layerId: layerIdSchema,
    userInstruction: z.string().max(1000).optional(),
    applyOpticalAnchoring: z.boolean().optional(),
    runVisionAudit: z.boolean().optional(),
    masterVersionId: optionalVersionIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface ResplitLayerPrepared {
    sceneId: string
    layerId: string
    pinnedMasterVersionId: string
    targetPlan: SceneLayerPlanItem
    allPlanLayers: SceneLayerPlanItem[]
    userInstruction?: string
    applyOpticalAnchoring: boolean
    runVisionAudit: boolean
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const resplitLayerJob = defineJobKind<
    z.infer<typeof resplitLayerInputSchema>,
    ResplitLayerPrepared
  >({
    kind: 'scene.resplitLayer',
    step: 'layers',
    input: resplitLayerInputSchema,
    locks: (input) => [`scene:${input.sceneId}/layers/${input.layerId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'layers')

      const masterImg = readSceneVersionImageDataUrl(
        ctx.sceneStore,
        scene.id,
        input.masterVersionId,
        SCENE_MASTER_SLOT
      )
      if (!masterImg) {
        throw new Error('请先生成整张场景定调图，再执行单层重拆。')
      }

      const safeLayerId = sanitizeSceneLayerId(input.layerId)
      const allPlanLayers = buildPlanLayersFromScene(scene)
      const targetPlan = allPlanLayers.find(
        (l) => l.id === safeLayerId || l.id === input.layerId
      )
      if (!targetPlan) {
        throw new Error(`未找到图层「${input.layerId}」。`)
      }

      return {
        title: `单层重拆：${scene.name} · ${targetPlan.label}`,
        target: {
          workshop: 'scene',
          assetId: scene.id,
          step: 'layers',
          slot: sceneLayerSlot(targetPlan.id),
        },
        input: {
          sceneId: scene.id,
          layerId: targetPlan.id,
          pinnedMasterVersionId: masterImg.versionId,
          targetPlan,
          allPlanLayers,
          userInstruction: input.userInstruction?.trim() || undefined,
          applyOpticalAnchoring: input.applyOpticalAnchoring !== false,
          runVisionAudit: Boolean(input.runVisionAudit),
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [{ key: targetPlan.id, label: `单层重拆「${targetPlan.label}」` }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)

      await helpers.runItem(input.layerId, async (itemCtx) => {
        itemCtx.setProgress(`正在重拆图层「${input.targetPlan.label}」…`)
        const masterImg = readSceneVersionImageDataUrl(
          ctx.sceneStore,
          scene.id,
          input.pinnedMasterVersionId,
          SCENE_MASTER_SLOT
        )
        if (!masterImg) {
          throw new Error('场景定调图文件缺失，无法执行单层重拆。')
        }
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size = input.imageSize || settings.imageSize || '1K'
        const partSegDataUrl = ctx.sceneStore.readDiagnosticFileDataUrl(scene.id, 'partSeg')

        const callLabel = `resplit-${input.layerId}`
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const extracted = await svc.extractSingleSceneLayer({
          masterSceneDataUrl: masterImg.dataUrl,
          aspectRatio: scene.aspectRatio,
          layer: input.targetPlan,
          allLayers: input.allPlanLayers,
          stylePack: ctx.stylePack,
          imageSize: size,
          userInstruction: input.userInstruction,
          partSegDataUrl,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, extracted.interactionId)) {
          itemCtx.addCost(extracted.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        // Reload latest scene stack so parallel sibling resplits are preserved
        const latestScene = requireSceneView(ctx.sceneStore, scene.id)
        const stackForAnchor: Array<{
          id: string
          label: string
          role: SceneLayerPlanItem['role']
          isOpaque: boolean
          pngBuffer: Buffer
        }> = []

        for (const l of latestScene.layers) {
          if (l.id === input.layerId) {
            stackForAnchor.push({
              id: l.id,
              label: l.label,
              role: l.role,
              isOpaque: l.isOpaque,
              pngBuffer: extracted.pngBuffer,
            })
            continue
          }
          const buf = ctx.sceneStore.readActiveFileBuffer(scene.id, sceneLayerSlot(l.id))
          if (buf) {
            stackForAnchor.push({
              id: l.id,
              label: l.label,
              role: l.role,
              isOpaque: l.isOpaque,
              pngBuffer: buf.buffer,
            })
          }
        }
        if (!stackForAnchor.some((l) => l.id === input.layerId)) {
          stackForAnchor.push({
            id: input.targetPlan.id,
            label: input.targetPlan.label,
            role: input.targetPlan.role,
            isOpaque: input.targetPlan.isOpaque,
            pngBuffer: extracted.pngBuffer,
          })
        }

        let targetPngBuffer = extracted.pngBuffer
        let targetTransparentRatio = extracted.transparentRatio
        let rawRecompositeDiffRatio: number | null | undefined
        let opticalAnchoringApplied = false

        if (input.applyOpticalAnchoring && stackForAnchor.length > 0) {
          try {
            const anchored = applyOpticalAnchoringToSceneLayers({
              masterPngBuffer: masterImg.buffer,
              layers: stackForAnchor.map((l) => ({
                id: l.id,
                isOpaque: l.isOpaque,
                pngBuffer: l.pngBuffer,
              })),
            })
            rawRecompositeDiffRatio = anchored.rawRecompositeDiffRatio
            const anchoredTarget = anchored.anchoredBuffers.get(input.layerId)
            if (anchoredTarget) {
              targetPngBuffer = anchoredTarget
              opticalAnchoringApplied = true
              try {
                targetTransparentRatio = measurePngAlphaStats(
                  decodePngBuffer(anchoredTarget)
                ).transparentRatio
              } catch {
                // Keep prior ratio
              }
            }
          } catch (anchorErr) {
            console.warn(
              '[sceneJobs] resplit optical anchoring skipped:',
              formatGeminiError(anchorErr)
            )
          }
        }

        // Recompute L-017 audit with the updated target layer buffer (never mutating sibling layers!)
        const auditLayers = stackForAnchor.map((l) => ({
          id: l.id,
          label: l.label,
          role: l.role,
          isOpaque: l.isOpaque,
          imageDataUrl: toDataUrl(
            (l.id === input.layerId ? targetPngBuffer : l.pngBuffer).toString('base64'),
            'image/png'
          ),
        }))

        const qa = await svc.evaluateSceneLayersAudit({
          masterSceneDataUrl: masterImg.dataUrl,
          layers: auditLayers,
          settings: input.runVisionAudit ? settings : undefined,
          skipVisionAudit: !input.runVisionAudit,
          rawRecompositeDiffRatio,
          opticalAnchoringApplied: opticalAnchoringApplied || undefined,
          signal: itemCtx.signal,
        })
        if (qa.estimatedCostUsd > 0) {
          itemCtx.addCost(qa.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.sceneStore.saveLayerVersion(scene.id, {
          ...input.targetPlan,
          transparentRatio: targetTransparentRatio,
          pngBuffer: targetPngBuffer,
          labelVersion: input.userInstruction
            ? `单层重拆「${input.targetPlan.label}」· ${input.userInstruction.slice(0, 18)}`
            : `单层重拆「${input.targetPlan.label}」`,
          jobId: helpers.job.id,
          interactionId: extracted.interactionId,
          recompositedPngBuffer: qa.recompositedPngBuffer,
          diffHeatmapPngBuffer: qa.diffHeatmapPngBuffer,
          audit: qa.audit,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 7. scene.relight (lock: `scene:<id>/layers` or `scene:<id>/layers/<layerId>`)
  //    - Bug #2 fix: per-layer JobItems with immediate persistence on each success,
  //      partial job state when subset fails, and `narrowToItems` retrying ONLY failed layers
  // --------------------------------------------------------------------------
  const relightInputSchema = z.object({
    sceneId: sceneIdSchema,
    layerIds: z.array(layerIdSchema).max(16).optional(),
    moodId: relightMoodInputSchema.optional(),
    includeMaster: z.boolean().optional(),
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface RelightTargetItem {
    layerId: string
    label: string
    pinnedVersionId: string
  }

  interface RelightPrepared {
    sceneId: string
    moodId: string
    targets: RelightTargetItem[]
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const relightJob = defineJobKind<z.infer<typeof relightInputSchema>, RelightPrepared>({
    kind: 'scene.relight',
    step: 'layers',
    input: relightInputSchema,
    locks: (input) => {
      if (input.targets.length === 1) {
        return [`scene:${input.sceneId}/layers/${input.targets[0].layerId}`]
      }
      return [`scene:${input.sceneId}/layers`]
    },
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      if (!ctx.capabilities.allowSceneRelight) {
        throw new Error(
          `当前项目风格「${ctx.stylePack.name}」未开放 2.5D 打光法线/深度贴图能力；如需开启请前往风格实验室勾选。`
        )
      }
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'layers')

      const targets: RelightTargetItem[] = []
      const seen = new Set<string>()
      const addTarget = (layerId: string) => {
        const key =
          layerId === SCENE_RELIGHT_MASTER_LAYER_ID
            ? SCENE_RELIGHT_MASTER_LAYER_ID
            : sanitizeSceneLayerId(layerId)
        if (seen.has(key)) return
        if (key === SCENE_RELIGHT_MASTER_LAYER_ID) {
          const masterImg = readSceneVersionImageDataUrl(
            ctx.sceneStore,
            scene.id,
            scene.activeMasterVersionId,
            SCENE_MASTER_SLOT
          )
          if (!masterImg) {
            throw new Error('请先生成整张场景定调图，再生成 HD-2D 法线/深度/金属度贴图。')
          }
          seen.add(key)
          targets.push({
            layerId: SCENE_RELIGHT_MASTER_LAYER_ID,
            label: '主场景 PBR',
            pinnedVersionId: masterImg.versionId,
          })
          return
        }
        const layer = scene.layers.find((l) => l.id === key || l.id === layerId)
        if (!layer) {
          throw new Error(`未找到要重光照的图层「${layerId}」。`)
        }
        const layerImg = readSceneVersionImageDataUrl(
          ctx.sceneStore,
          scene.id,
          layer.versionId,
          sceneLayerSlot(layer.id)
        )
        if (!layerImg) {
          throw new Error(`图层「${layer.label}」图像文件缺失，无法执行重光照。`)
        }
        seen.add(layer.id)
        targets.push({
          layerId: layer.id,
          label: layer.label,
          pinnedVersionId: layerImg.versionId,
        })
      }

      if (input.layerIds && input.layerIds.length > 0) {
        for (const lid of input.layerIds) {
          addTarget(lid)
        }
        if (input.includeMaster) {
          addTarget(SCENE_RELIGHT_MASTER_LAYER_ID)
        }
      } else if (scene.layers.length > 0) {
        for (const layer of scene.layers) {
          addTarget(layer.id)
        }
        if (input.includeMaster) {
          addTarget(SCENE_RELIGHT_MASTER_LAYER_ID)
        }
      } else {
        addTarget(SCENE_RELIGHT_MASTER_LAYER_ID)
      }

      if (targets.length === 0) {
        throw new Error('没有可执行重光照的目标图层。')
      }

      const moodId = input.moodId ?? 'pbr'
      return {
        title:
          targets.length === 1
            ? `重光照：${scene.name} · ${targets[0].label}`
            : `场景逐层重光照（${targets.length} 层）：${scene.name}`,
        target: {
          workshop: 'scene',
          assetId: scene.id,
          step: 'layers',
          slot: targets.length === 1 ? `relight:${targets[0].layerId}` : 'layers',
        },
        input: {
          sceneId: scene.id,
          moodId,
          targets,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: targets.map((t) => ({
          key: t.layerId,
          label: `重光照 · ${t.label}`,
        })),
      }
    },
    narrowToItems: (input, itemKeys) => {
      const wanted = new Set(itemKeys)
      const remaining = input.targets.filter((t) => wanted.has(t.layerId))
      return {
        ...input,
        targets: remaining.length > 0 ? remaining : input.targets,
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
      const imageSize = input.imageSize || settings.imageSize || '1K'

      const completedAudits: Array<{ layerLabel: string; audit: RelightMapsAuditReport }> = []

      // Run all target layers concurrently; geminiScheduler governs global image concurrency
      // and per-lane 60s circuit breaking. Every succeeded layer is persisted IMMEDIATELY
      // to `relight:<layerId>` so partial failures NEVER discard completed layers!
      await Promise.allSettled(
        input.targets.map((target) =>
          helpers.runItem(target.layerId, async (itemCtx) => {
            itemCtx.setProgress(`正在生成「${target.label}」重光照贴图（法线 / 深度 / 金属度）…`)
            const sourceImg =
              target.layerId === SCENE_RELIGHT_MASTER_LAYER_ID
                ? readSceneVersionImageDataUrl(
                    ctx.sceneStore,
                    scene.id,
                    target.pinnedVersionId,
                    SCENE_MASTER_SLOT
                  )
                : readSceneVersionImageDataUrl(
                    ctx.sceneStore,
                    scene.id,
                    target.pinnedVersionId,
                    sceneLayerSlot(target.layerId)
                  )
            if (!sourceImg) {
              throw new Error(`目标「${target.label}」原图文件缺失，无法执行重光照。`)
            }

            const callPrefix = 'relight'
            const kinds: RelightMapKind[] = ['normals', 'depth', 'metalness']
            const prevIds: Record<RelightMapKind, string | undefined> = {
              normals: itemCtx.getRecordedInteraction(`${callPrefix}-normals`),
              depth: itemCtx.getRecordedInteraction(`${callPrefix}-depth`),
              metalness: itemCtx.getRecordedInteraction(`${callPrefix}-metalness`),
            }

            const maps = await svc.generateRelightMaps({
              sourceImageDataUrl: sourceImg.dataUrl,
              aspectRatio: scene.aspectRatio,
              subjectKind: 'scene',
              imageSize,
              signal: itemCtx.signal,
              callLabelPrefix: callPrefix,
            })

            const newCalls = kinds.filter(
              (k) => !isResumedInteraction(prevIds[k], maps.interactionIds[k])
            ).length
            if (newCalls > 0) {
              const billedUsd =
                newCalls === kinds.length
                  ? maps.estimatedCostUsd
                  : Number((estimateImageCostUsd(IMAGE_MODEL, imageSize) * newCalls).toFixed(4))
              itemCtx.addCost(billedUsd)
            }

            if (helpers.isCancelled() || itemCtx.signal.aborted) return

            const saved = ctx.sceneStore.saveRelightVersion(scene.id, {
              layerId: target.layerId,
              moodId: input.moodId,
              normalPngBuffer: maps.normalPngBuffer,
              depthMetalPngBuffer: maps.depthMetalPngBuffer,
              label:
                target.layerId === SCENE_RELIGHT_MASTER_LAYER_ID
                  ? `HD-2D PBR 光照贴图（${input.moodId}）`
                  : `重光照（${input.moodId} · ${target.label}）`,
              jobId: helpers.job.id,
              interactionId:
                maps.interactionIds.normals ||
                maps.interactionIds.depth ||
                maps.interactionIds.metalness,
              relightAudit: maps.audit,
              extraMeta: {
                interactionIds: maps.interactionIds,
              },
            })
            completedAudits.push({ layerLabel: target.label, audit: maps.audit })
            itemCtx.setVersionId(saved.version.id)
          })
        )
      )

      if (completedAudits.length > 1 && !helpers.isCancelled()) {
        const aggregated = aggregateRelightAudits(completedAudits)
        if (aggregated) {
          ctx.sceneStore.update(scene.id, { relightAudit: aggregated })
        }
      }
    },
  })

  // --------------------------------------------------------------------------
  // 8. scene.extractObjects (lock: `scene:<id>/objects`)
  // --------------------------------------------------------------------------
  const extractObjectsInputSchema = z.object({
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

  interface ExtractObjectsPrepared {
    sceneId: string
    mode: 'single' | 'batch'
    pinnedMasterVersionId: string
    objectName?: string
    objectHint?: string
    objectNames: string[]
    markupUploadId: string | null
    placementMode: 'centered' | 'placed'
    removeFromBackdrop: boolean
    updateSceneMaster: boolean
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const extractObjectsJob = defineJobKind<
    z.infer<typeof extractObjectsInputSchema>,
    ExtractObjectsPrepared
  >({
    kind: 'scene.extractObjects',
    step: 'master',
    input: extractObjectsInputSchema,
    locks: (input) => [`scene:${input.sceneId}/objects`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)
      assertStepReady(SCENE_STEPS, scene.progress, 'master')

      const masterImg = readSceneVersionImageDataUrl(
        ctx.sceneStore,
        scene.id,
        input.masterVersionId,
        SCENE_MASTER_SLOT
      )
      if (!masterImg) {
        throw new Error('请先生成整张场景定调图，再提取透明场景物件。')
      }

      assertUploadExists(scope, input.markupUploadId, uploadOptions, '红笔圈选标注')

      const names = (input.objectNames || []).map((n) => n.trim()).filter(Boolean)
      const singleName =
        (input.objectName || '').trim() ||
        (names.length === 1 ? names[0] : '') ||
        (input.markupUploadId ? '圈选提取物件' : '')
      const effectiveMode: 'single' | 'batch' =
        input.mode === 'batch' || names.length > 1 ? 'batch' : 'single'

      if (effectiveMode === 'batch') {
        if (!input.markupUploadId && names.length === 0) {
          throw new Error('请在场景图上圈选标号或填写至少 1 个物件名称。')
        }
      } else if (!singleName) {
        throw new Error('请输入要从场景中提取的物件名称，或在场景图上红笔圈选目标。')
      }

      const title =
        effectiveMode === 'batch'
          ? `批量提取场景物件（${names.length || '圈选'}）：${scene.name}`
          : `提取场景物件「${singleName}」：${scene.name}`

      return {
        title,
        target: { workshop: 'scene', assetId: scene.id, step: 'master', slot: 'objects' },
        input: {
          sceneId: scene.id,
          mode: effectiveMode,
          pinnedMasterVersionId: masterImg.versionId,
          objectName: singleName || undefined,
          objectHint: input.objectHint?.trim() || undefined,
          objectNames: names,
          markupUploadId: input.markupUploadId ?? null,
          placementMode: input.placementMode === 'placed' ? 'placed' : 'centered',
          removeFromBackdrop: Boolean(input.removeFromBackdrop),
          updateSceneMaster: Boolean(input.updateSceneMaster),
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [
          {
            key: 'extract-objects',
            label:
              effectiveMode === 'batch'
                ? `批量提取场景物件（${names.length || '圈选'} 项）`
                : `提取场景物件「${singleName}」`,
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const scene = requireSceneView(ctx.sceneStore, input.sceneId)

      await helpers.runItem('extract-objects', async (itemCtx) => {
        const masterImg = readSceneVersionImageDataUrl(
          ctx.sceneStore,
          scene.id,
          input.pinnedMasterVersionId,
          SCENE_MASTER_SLOT
        )
        if (!masterImg) {
          throw new Error('场景定调图文件缺失，无法提取物件。')
        }
        const markupDataUrl = readUploadAsDataUrl(
          helpers.scope,
          input.markupUploadId,
          uploadOptions
        )
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

        if (input.mode === 'batch') {
          itemCtx.setProgress(`正在批量提取场景物件「${scene.name}」…`)
          const size = input.imageSize || '2K'
          const callLabel = 'extract-objects-batch'
          const prevId = itemCtx.getRecordedInteraction(callLabel)
          const result = await svc.extractScenePropsBatchSheet({
            masterSceneDataUrl: masterImg.dataUrl,
            aspectRatio: scene.aspectRatio,
            propNames: input.objectNames,
            markupDataUrl,
            removeFromBackdrop: input.removeFromBackdrop,
            stylePack: ctx.stylePack,
            imageSize: size,
            signal: itemCtx.signal,
            callLabel,
          })
          if (!isResumedInteraction(prevId, result.interactionId)) {
            itemCtx.addCost(result.estimatedCostUsd)
          }
          if (helpers.isCancelled() || itemCtx.signal.aborted) return

          if (input.updateSceneMaster && result.cleanedSceneDataUrl) {
            ctx.sceneStore.saveMasterVersion(scene.id, {
              pngBuffer: dataUrlToBuffer(result.cleanedSceneDataUrl),
              label: '批量拆件后干净底图',
              jobId: helpers.job.id,
              interactionId: result.interactionId,
            })
          }

          let lastVersionId = ''
          for (const item of result.items) {
            const saved = ctx.sceneStore.saveExtractedObject(scene.id, {
              name: item.name,
              prompt: `批量同板拆件：${item.name}`,
              pngBuffer: dataUrlToBuffer(item.imageDataUrl),
              placementMode: 'centered',
              label: `批量提取 · ${item.name}`,
              jobId: helpers.job.id,
              interactionId: result.interactionId,
            })
            lastVersionId = saved.version.id
          }
          if (lastVersionId) {
            itemCtx.setVersionId(lastVersionId)
          }
          return
        }

        const targetName = input.objectName || '场景物件'
        itemCtx.setProgress(`正在提取场景物件「${targetName}」…`)
        const size = input.imageSize || settings.imageSize || '1K'
        const callLabel = input.removeFromBackdrop ? 'extract-object-2out' : 'extract-object'
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.extractSceneProp({
          masterSceneDataUrl: masterImg.dataUrl,
          aspectRatio: scene.aspectRatio,
          propName: targetName,
          propHint: input.objectHint,
          markupDataUrl,
          placementMode: input.placementMode,
          removeFromBackdrop: input.removeFromBackdrop,
          stylePack: ctx.stylePack,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        if (input.updateSceneMaster && result.cleanedSceneDataUrl) {
          ctx.sceneStore.saveMasterVersion(scene.id, {
            pngBuffer: dataUrlToBuffer(result.cleanedSceneDataUrl),
            label: `移除「${targetName}」后场景底图`,
            jobId: helpers.job.id,
            interactionId: result.interactionId,
          })
        }

        const saved = ctx.sceneStore.saveExtractedObject(scene.id, {
          name: targetName,
          prompt: input.objectHint || targetName,
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          placementMode: input.placementMode,
          label: `场景提取 · ${targetName}`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  return {
    master: masterJob,
    tile: tileJob,
    fixSeam: fixSeamJob,
    autotile: autotileJob,
    decomposeLayers: decomposeLayersJob,
    resplitLayer: resplitLayerJob,
    relight: relightJob,
    extractObjects: extractObjectsJob,
  }
}

export type SceneJobKinds = ReturnType<typeof createSceneJobKinds>

export function registerSceneJobKinds(
  engine: JobEngine,
  deps: SceneJobsDeps = {}
): SceneJobKinds {
  const kinds = createSceneJobKinds(deps)
  engine.register(kinds.master)
  engine.register(kinds.tile)
  engine.register(kinds.fixSeam)
  engine.register(kinds.autotile)
  engine.register(kinds.decomposeLayers)
  engine.register(kinds.resplitLayer)
  engine.register(kinds.relight)
  engine.register(kinds.extractObjects)
  return kinds
}

export const sceneJobKinds = registerSceneJobKinds(jobEngine)
