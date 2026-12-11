/**
 * Background job kind definitions for UI Workshop AI operations:
 * - `ui.generate` (lock: `ui:<id>`)        Generate/regenerate UI frame in `png_rgba` or `svg_layering` mode
 *                                          with L-015 backdrop peeling & automatic 9-slice margin suggestion
 * - `ui.audit`    (lock: `ui:<id>/audit`)  Gemini 4 Vision readability, contrast & 9-slice readiness QA
 *
 * Every job runs in game scope (`games/<gameId>/_jobs/`), enforces `assertStepReady` gating
 * against `UI_STEPS`, pins input version IDs in `prepare`, supports stable `callLabel` `$0`
 * resume and remote `interactions.cancel`, and never writes output after cancellation.
 */

import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, UI_STEPS } from '../../../shared/pipelines.js'
import {
  normalizeStyleCapabilities,
  stylePackToLegacyCharacterStyle,
  UI_CATEGORY_META,
  type GameProject,
  type GeminiImageSize,
  type ModelSettings,
  type StyleCapabilities,
  type StylePack,
  type UiAssetCategory,
  type UiOutputMode,
} from '../../../shared/types.js'
import { resolveModelSettings } from '../../config.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import type { StylePackGenerationContext } from '../../services/spriteGenerator.js'
import {
  auditUiAssetReadability,
  generateUiAsset,
} from '../../services/uiDirector.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
} from '../../storage/gameProjectStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../../storage/stylePackStore.js'
import type { UiAspectRatio, UiStore } from '../../storage/uiStore.js'
import { createAbortError } from '../jobContext.js'
import { defineJobKind, jobEngine, type JobEngine } from '../jobEngine.js'

const uiCategorySchema = z.enum(['panel', 'button', 'bar_frame', 'slot_frame'])
const uiOutputModeSchema = z.enum(['png_rgba', 'svg_layering'])
const uiAspectRatioSchema = z.enum(['1:1', '4:3', '16:9', '4:1'])
const imageSizeSchema = z.enum(['1K', '2K', '4K'])

const optionalIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: imageSizeSchema.optional(),
    batchImageSize: imageSizeSchema.optional(),
  })
  .optional()

export interface ResolvedUiJobGameContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  uiStore: UiStore
}

export interface UiJobServices {
  generateUiAsset: typeof generateUiAsset
  auditUiAssetReadability: typeof auditUiAssetReadability
}

export interface UiJobsDeps {
  resolveGameContext?: (gameId: string) => ResolvedUiJobGameContext
  uploadOptions?: UploadStorageOptions
  services?: Partial<UiJobServices>
}

const DEFAULT_SERVICES: UiJobServices = {
  generateUiAsset,
  auditUiAssetReadability,
}

function defaultResolveGameContext(gameId: string): ResolvedUiJobGameContext {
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
  const anchorDataUrl = readStyleAnchorDataUrl(stylePack.id, 'neutral_char')
  const stores = getGameScopedStores(game.id)
  return {
    gameId: game.id,
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    uiStore: stores.ui,
  }
}

function requireGameScope(scope: JobScope): string {
  if (scope.kind !== 'game' || !scope.gameId) {
    throw new Error('UI 资产任务必须在具体游戏项目作用域内运行。')
  }
  return scope.gameId
}

function isResumedInteraction(
  prevId: string | undefined,
  returnedId: string | undefined
): boolean {
  return Boolean(prevId && returnedId && prevId === returnedId)
}

function consumeUploadIntoBuffer(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): { buffer: Buffer; filename: string } {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到上传文件 "${uploadId}"，请重新上传后再试。`)
  }
  const buffer = fs.readFileSync(filePath)
  const ext = path.extname(filePath).toLowerCase() || '.png'
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup race
  }
  return { buffer, filename: `reference${ext}` }
}

// ============================================================================
// Factory for UI Job Kinds
// ============================================================================

export function createUiJobKinds(deps: UiJobsDeps = {}) {
  const resolveGame = deps.resolveGameContext ?? defaultResolveGameContext
  const uploadOptions = deps.uploadOptions
  const svc: UiJobServices = { ...DEFAULT_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. ui.generate (`ui:<id>`)
  // --------------------------------------------------------------------------
  const generateInputSchema = z.object({
    uiId: optionalIdSchema,
    name: z.string().trim().max(120).optional(),
    category: uiCategorySchema.optional(),
    outputMode: uiOutputModeSchema.optional(),
    aspectRatio: uiAspectRatioSchema.optional(),
    prompt: z.string().max(2000).optional(),
    paletteNote: z.string().max(500).optional(),
    suiteRefAssetId: optionalIdSchema,
    suiteRefVersionId: optionalVersionIdSchema,
    referenceUploadId: optionalUploadIdSchema,
    referenceVersionId: optionalVersionIdSchema,
    applySuggestedMargins: z.boolean().optional(),
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  type GeneratePrepared = {
    uiId: string
    name: string
    category: UiAssetCategory
    outputMode: UiOutputMode
    aspectRatio: UiAspectRatio
    prompt: string
    paletteNote?: string
    suiteRefAssetId?: string | null
    suiteRefVersionId?: string | null
    suiteRefName?: string | null
    referenceVersionId?: string | null
    applySuggestedMargins: boolean
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const generateJob = defineJobKind<z.infer<typeof generateInputSchema>, GeneratePrepared>({
    kind: 'ui.generate',
    step: 'create',
    input: generateInputSchema,
    locks: (input) => [`ui:${input.uiId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
      const existing = input.uiId ? ctx.uiStore.get(input.uiId) : null
      if (input.uiId && !existing) {
        throw new Error(`UI 资产 "${input.uiId}" 不存在。`)
      }

      const category: UiAssetCategory = input.category ?? existing?.category ?? 'panel'
      const outputMode: UiOutputMode = input.outputMode ?? existing?.outputMode ?? 'png_rgba'
      const prompt = (input.prompt ?? existing?.prompt ?? '').trim()
      if (!prompt) {
        throw new Error('请输入 UI 组件的外观与材质描述。')
      }

      if (outputMode === 'svg_layering' && !ctx.capabilities.allowUiSvgLayering) {
        throw new Error(
          ctx.stylePack.fusion.artRoute === 'pixel'
            ? '像素画风不支持矢量分层 SVG（会丢失像素网格质感），请使用「透明光栅 PNG」管线。'
            : `当前项目风格「${ctx.stylePack.name}」未开放 UI 分层 SVG 能力；如需开启请前往风格实验室勾选。`
        )
      }

      const catMeta = UI_CATEGORY_META[category]
      const aspectRatio: UiAspectRatio =
        input.aspectRatio ??
        (existing && existing.category === category ? existing.aspectRatio : catMeta.aspectRatio)
      const name = input.name?.trim() || existing?.name || prompt.slice(0, 14) || '新建 UI 组件'
      const paletteNote =
        input.paletteNote !== undefined ? input.paletteNote.trim() || undefined : existing?.paletteNote
      const suiteRefAssetId =
        input.suiteRefAssetId !== undefined
          ? input.suiteRefAssetId || null
          : existing?.suiteRefAssetId ?? null

      let suiteRefVersionId: string | null = input.suiteRefVersionId ?? null
      let suiteRefName: string | null = null
      if (suiteRefAssetId) {
        const refAsset = ctx.uiStore.get(suiteRefAssetId)
        if (!refAsset) {
          throw new Error(`套件参考 UI 资产 "${suiteRefAssetId}" 不存在。`)
        }
        suiteRefVersionId = suiteRefVersionId ?? refAsset.activeVersionId
        suiteRefName = refAsset.name
      }

      if (input.referenceUploadId) {
        const refPath = resolveUploadFilePath(scope, input.referenceUploadId, uploadOptions)
        if (!fs.existsSync(refPath)) {
          throw new Error(`上传文件 "${input.referenceUploadId}" 不存在或已过期，请重新上传。`)
        }
      }

      const previewProgress = existing?.progress ?? {
        hasAssets: false,
        hasImage: false,
        hasSlice: false,
        hasExported: false,
      }
      assertStepReady(UI_STEPS, previewProgress, 'create')

      const initialReferenceVersionId: string | null =
        input.referenceVersionId !== undefined
          ? input.referenceVersionId
          : existing?.activeReferenceVersionId ?? null

      const imageSize: GeminiImageSize = input.imageSize ?? settings.imageSize ?? '1K'
      const modeLabel = outputMode === 'svg_layering' ? '矢量分层 SVG' : '透明光栅 PNG'

      const basePrepared: GeneratePrepared = {
        uiId: existing?.id ?? '',
        name,
        category,
        outputMode,
        aspectRatio,
        prompt,
        paletteNote,
        suiteRefAssetId,
        suiteRefVersionId,
        suiteRefName,
        referenceVersionId: initialReferenceVersionId,
        applySuggestedMargins: input.applySuggestedMargins !== false,
        imageSize,
        models: input.models,
      }

      return {
        title: `生成 UI「${name}」(${modeLabel})`,
        target: existing
          ? {
              workshop: 'ui',
              assetId: existing.id,
              step: 'create',
              href: `/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(existing.id)}/create`,
            }
          : {
              workshop: 'ui',
              step: 'create',
              href: `/g/${encodeURIComponent(gameId)}/ui/create`,
            },
        input: basePrepared,
        locks: existing ? [`ui:${existing.id}`] : [],
        items: [
          {
            key: 'generate',
            label: `${catMeta.shortLabel} · ${modeLabel}`,
            cancellable: true,
          },
        ],
        commit: () => {
          const target = existing
            ? ctx.uiStore.update(existing.id, {
                name,
                category,
                outputMode,
                aspectRatio,
                prompt,
                paletteNote,
                suiteRefAssetId,
              })
            : ctx.uiStore.create({
                name,
                category,
                outputMode,
                aspectRatio,
                prompt,
                paletteNote,
                stylePackId: ctx.stylePack.id,
                isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
                suiteRefAssetId,
              })

          let referenceVersionId = initialReferenceVersionId
          if (input.referenceUploadId) {
            const uploaded = consumeUploadIntoBuffer(scope, input.referenceUploadId, uploadOptions)
            const savedRef = ctx.uiStore.saveReferenceVersion(target.id, {
              buffer: uploaded.buffer,
              filename: uploaded.filename,
              label: '生成参考图',
            })
            referenceVersionId = savedRef.version.id
          }

          return {
            title: `生成 UI「${target.name}」(${modeLabel})`,
            target: {
              workshop: 'ui',
              assetId: target.id,
              step: 'create',
              href: `/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(target.id)}/create`,
            },
            locks: [`ui:${target.id}`],
            input: {
              ...basePrepared,
              uiId: target.id,
              name: target.name,
              referenceVersionId,
            },
          }
        },
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const callLabel = input.outputMode === 'svg_layering' ? 'ui-svg-layering' : 'ui-raster'

      await helpers.runItem('generate', async (itemCtx) => {
        itemCtx.setProgress(
          input.outputMode === 'svg_layering'
            ? '正在调用 Nano Banana 3 生成矢量分层 SVG 并剥离白底…'
            : '正在调用 Nano Banana 3 生成透明 9-Slice UI 组件…'
        )

        const suiteRefDataUrl =
          input.suiteRefAssetId && input.suiteRefAssetId !== input.uiId
            ? ctx.uiStore.readBaseImageDataUrl(input.suiteRefAssetId, input.suiteRefVersionId)
            : null
        const referenceDataUrl = input.referenceVersionId
          ? ctx.uiStore.readReferenceImageDataUrl(input.uiId, input.referenceVersionId)
          : null

        const prevInteractionId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generateUiAsset({
          category: input.category,
          outputMode: input.outputMode,
          aspectRatio: input.aspectRatio,
          prompt: input.prompt,
          paletteNote: input.paletteNote,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          suiteRefDataUrl,
          suiteRefName: input.suiteRefName,
          referenceDataUrl,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          imageSize: input.imageSize,
          signal: itemCtx.signal,
          callLabel,
        })

        if (itemCtx.signal.aborted) {
          throw createAbortError(itemCtx.signal)
        }

        const resumed = isResumedInteraction(prevInteractionId, result.interactionId)
        itemCtx.addCost(resumed ? 0 : result.estimatedCostUsd)

        const saved = ctx.uiStore.saveBaseVersion(input.uiId, {
          imageDataUrl: result.imageDataUrl,
          svgText: result.svgText,
          svgGroupCount: result.svgGroupCount,
          outputMode: result.outputMode,
          aspectRatio: result.aspectRatio,
          prompt: input.prompt,
          paletteNote: input.paletteNote,
          suiteRefAssetId: input.suiteRefAssetId,
          suggestedSliceMargins: result.suggestedSliceMargins,
          applySuggestedMargins: input.applySuggestedMargins,
          label:
            result.outputMode === 'svg_layering'
              ? `SVG 分层生成 (${input.imageSize})`
              : `透明光栅生成 (${input.imageSize})`,
          jobId: helpers.job.id,
          interactionId: result.interactionId || undefined,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 2. ui.audit (`ui:<id>/audit`)
  // --------------------------------------------------------------------------
  const auditInputSchema = z.object({
    uiId: z.string().trim().min(1, '缺少 UI 资产 ID。').max(64),
    baseVersionId: optionalVersionIdSchema,
    models: modelSettingsOverrideSchema,
  })

  type AuditPrepared = {
    uiId: string
    name: string
    category: UiAssetCategory
    baseVersionId: string
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const auditJob = defineJobKind<z.infer<typeof auditInputSchema>, AuditPrepared>({
    kind: 'ui.audit',
    step: 'preview',
    input: auditInputSchema,
    locks: (input) => [`ui:${input.uiId}/audit`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const existing = ctx.uiStore.get(input.uiId)
      if (!existing) {
        throw new Error(`UI 资产 "${input.uiId}" 不存在。`)
      }

      assertStepReady(UI_STEPS, existing.progress, 'preview')

      const baseVersionId = input.baseVersionId ?? existing.activeVersionId
      if (!baseVersionId) {
        throw new Error('请先生成或上传 UI 图像后再执行可读性体检。')
      }
      const dataUrl = ctx.uiStore.readBaseImageDataUrl(existing.id, baseVersionId)
      if (!dataUrl) {
        throw new Error('原始 UI 图片文件缺失，无法执行可读性体检。')
      }

      const prepared: AuditPrepared = {
        uiId: existing.id,
        name: existing.name,
        category: existing.category,
        baseVersionId,
        models: input.models,
      }

      return {
        title: `UI 可读性体检「${existing.name}」`,
        target: {
          workshop: 'ui',
          assetId: existing.id,
          step: 'preview',
          href: `/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(existing.id)}/preview`,
        },
        input: prepared,
        locks: [`ui:${existing.id}/audit`],
        items: [
          {
            key: 'audit',
            label: '九宫格与文字对比度体检',
            cancellable: false,
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

      await helpers.runItem('audit', async (itemCtx) => {
        itemCtx.setProgress('正在评估正视平面、九宫格对称度与承字对比度…')
        const imageDataUrl = ctx.uiStore.readBaseImageDataUrl(input.uiId, input.baseVersionId)
        if (!imageDataUrl) {
          throw new Error('原始 UI 图片丢失，无法执行体检。')
        }

        const result = await svc.auditUiAssetReadability({
          imageDataUrl,
          category: input.category,
          name: input.name,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          settings,
          signal: itemCtx.signal,
          callLabel: 'ui-audit',
        })

        if (itemCtx.signal.aborted) {
          throw createAbortError(itemCtx.signal)
        }

        itemCtx.addCost(result.estimatedCostUsd)
        ctx.uiStore.update(input.uiId, {
          lastAudit: result.audit,
          hasPreviewed: true,
        })
        itemCtx.setVersionId(input.baseVersionId)
      })
    },
  })

  return {
    generate: generateJob,
    audit: auditJob,
  }
}

export type UiJobKinds = ReturnType<typeof createUiJobKinds>

export function registerUiJobKinds(engine: JobEngine, deps: UiJobsDeps = {}): UiJobKinds {
  const kinds = createUiJobKinds(deps)
  engine.register(kinds.generate)
  engine.register(kinds.audit)
  return kinds
}

export const uiJobKinds = registerUiJobKinds(jobEngine)
