/**
 * Background job kind definitions for Style Lab AI operations (persisted under `styles/_jobs/`):
 * - `style.extract`   (lock `style:<id>` or `style:__extract_new__`)
 * - `style.refine`    (lock `style:<id>`)
 * - `style.benchmark` (lock `style:<id>/benchmarks` or `style:<id>/benchmarks/<slot>`)
 *
 * Every job runs strictly under scope `{ kind: 'styles' }`, enforces `STYLE_STEPS` gating,
 * records per-item `interactionId` under fixed `callLabel` for `$0` resume, persists each
 * completed benchmark slot immediately into `versionStore` (`benchmark:<slot>`), and supports
 * partial-failure preservation + `narrowToItems` retry.
 */

import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, STYLE_STEPS } from '../../../shared/pipelines.js'
import type {
  GeminiImageSize,
  ModelSettings,
  StyleBenchmarkSlot,
  StylePackRefInfo,
} from '../../../shared/types.js'
import { resolveModelSettings } from '../../config.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import { formatGeminiError, parseDataUrl, toDataUrl } from '../../services/geminiClient.js'
import {
  auditStyleBenchmarks,
  DEFAULT_BENCHMARK_PROMPTS,
  extractStyleFromReferences,
  generateSingleBenchmarkImage,
  refineStyleBibleWithInstruction,
} from '../../services/styleDirector.js'
import { sanitizeId } from '../../storage/fsUtils.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
} from '../../storage/gameProjectStore.js'
import {
  defaultStyleStore,
  isStyleBenchmarkSlot,
  STYLE_BENCHMARK_LABELS_ZH,
  STYLE_BENCHMARK_SLOTS,
  type StylePackStore,
} from '../../storage/stylePackStore.js'
import { isAbortError } from '../jobContext.js'
import { defineJobKind, jobEngine, type JobEngine } from '../jobEngine.js'

const stylePackIdSchema = z.string().trim().min(1, '缺少风格包 ID。').max(64)
const uploadIdSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
const optionalUploadIdSchema = uploadIdSchema.nullable().optional()

const benchmarkSlotSchema = z.enum([
  'neutral_char',
  'contrast_char',
  'scene_tile',
  'prop_item',
  'ui_frame',
])

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: z.enum(['1K', '2K', '4K']).optional(),
    batchImageSize: z.enum(['1K', '2K', '4K']).optional(),
  })
  .optional()

export interface StyleJobServices {
  extractStyleFromReferences: typeof extractStyleFromReferences
  refineStyleBibleWithInstruction: typeof refineStyleBibleWithInstruction
  generateSingleBenchmarkImage: typeof generateSingleBenchmarkImage
  auditStyleBenchmarks: typeof auditStyleBenchmarks
}

export interface StyleJobsDeps {
  styleStore?: StylePackStore
  findGamesReferencingStylePack?: (stylePackId: string) => StylePackRefInfo[]
  readCharacterMasterDataUrl?: (gameId: string, characterId: string) => string | null
  uploadOptions?: UploadStorageOptions
  services?: Partial<StyleJobServices>
}

const DEFAULT_STYLE_JOB_SERVICES: StyleJobServices = {
  extractStyleFromReferences,
  refineStyleBibleWithInstruction,
  generateSingleBenchmarkImage,
  auditStyleBenchmarks,
}

function defaultReadCharacterMasterDataUrl(gameId: string, characterId: string): string | null {
  if (!loadGameProject(gameId)) return null
  const master = getGameScopedStores(gameId).characters.resolveActiveFile(characterId, 'master')
  if (!master || !fs.existsSync(master.absPath)) return null
  const buf = fs.readFileSync(master.absPath)
  return toDataUrl(buf.toString('base64'), master.mimeType || 'image/png')
}

function requireStylesScope(scope: JobScope): void {
  if (scope.kind !== 'styles') {
    throw new Error('风格实验室任务必须在全局风格作用域（styles）内运行。')
  }
}

function inferImageMimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

function readStyleUploadBuffer(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): { buffer: Buffer; mimeType: string; extension: string; dataUrl: string } {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到上传文件 "${uploadId}"，请重新上传后再试。`)
  }
  const buffer = fs.readFileSync(filePath)
  const mimeType = inferImageMimeFromPath(filePath)
  const extension = path.extname(filePath).toLowerCase() || '.png'
  return {
    buffer,
    mimeType,
    extension,
    dataUrl: toDataUrl(buffer.toString('base64'), mimeType),
  }
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  const parsed = parseDataUrl(dataUrl)
  return Buffer.from(parsed.data, 'base64')
}

function isResumedInteraction(prevId: string | undefined, returnedId: string | undefined): boolean {
  return Boolean(prevId && returnedId && prevId === returnedId)
}

function orderBenchmarkSlots(slots: readonly StyleBenchmarkSlot[]): StyleBenchmarkSlot[] {
  const seen = new Set<StyleBenchmarkSlot>()
  const out: StyleBenchmarkSlot[] = []
  if (slots.includes('neutral_char')) {
    seen.add('neutral_char')
    out.push('neutral_char')
  }
  for (const s of slots) {
    if (!seen.has(s)) {
      seen.add(s)
      out.push(s)
    }
  }
  return out
}

function sanitizeCustomPrompts(
  raw?: Record<string, string>
): Partial<Record<StyleBenchmarkSlot, string>> | undefined {
  if (!raw) return undefined
  const out: Partial<Record<StyleBenchmarkSlot, string>> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (!isStyleBenchmarkSlot(key)) continue
    const trimmed = String(val || '').trim()
    if (trimmed) out[key] = trimmed
  }
  return Object.keys(out).length > 0 ? out : undefined
}

// ============================================================================
// Input Schemas (exported for reuse in `trpc/routers/styles.ts`)
// ============================================================================

export const styleExtractInputSchema = z.object({
  stylePackId: stylePackIdSchema.optional(),
  name: z.string().trim().max(120).optional(),
  uploadIds: z.array(uploadIdSchema).max(3).optional(),
  referenceIds: z.array(z.string().trim().min(1).max(64)).max(3).optional(),
  sourceGameId: z.string().trim().min(1).max(64).optional(),
  sourceCharacterId: z.string().trim().min(1).max(64).optional(),
  fusionNote: z.string().max(1000).optional(),
  preferredArtRoute: z.enum(['hd_2d', 'pixel']).optional(),
  models: modelSettingsOverrideSchema,
})

export const styleRefineInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  instruction: z.string().trim().min(1, '请输入风格微调指令。').max(1000),
  models: modelSettingsOverrideSchema,
})

export const styleBenchmarkInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  mode: z.enum(['character_pair', 'full_4_panel']).optional(),
  slots: z.array(benchmarkSlotSchema).min(1).max(5).optional(),
  customPrompts: z.record(z.string(), z.string().max(1000)).optional(),
  sourceRefUploadId: optionalUploadIdSchema,
  sourceReferenceId: z.string().trim().min(1).max(64).nullable().optional(),
  reuseExistingNeutral: z.boolean().optional(),
  skipAudit: z.boolean().optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

// ============================================================================
// Factory for All 3 Style Lab Job Kinds
// ============================================================================

export function createStyleJobKinds(deps: StyleJobsDeps = {}) {
  const styleStore = deps.styleStore ?? defaultStyleStore
  const findReferencingGames = deps.findGamesReferencingStylePack ?? findGamesReferencingStylePack
  const readCharacterMaster = deps.readCharacterMasterDataUrl ?? defaultReadCharacterMasterDataUrl
  const uploadOptions = deps.uploadOptions
  const svc: StyleJobServices = { ...DEFAULT_STYLE_JOB_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. style.extract
  // --------------------------------------------------------------------------
  type StyleExtractPrepared = z.infer<typeof styleExtractInputSchema>

  const extractJob = defineJobKind<z.infer<typeof styleExtractInputSchema>, StyleExtractPrepared>({
    kind: 'style.extract',
    step: 'configure',
    input: styleExtractInputSchema,
    locks: (input) => (input.stylePackId ? [`style:${input.stylePackId}`] : ['style:__extract_new__']),
    prepare: (input, scope) => {
      requireStylesScope(scope)

      let existingName: string | null = null
      let existingId: string | undefined
      if (input.stylePackId) {
        const view = styleStore.getView(input.stylePackId, findReferencingGames)
        if (!view) {
          throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
        }
        assertStepReady(STYLE_STEPS, view.progress, 'configure')
        existingName = view.name
        existingId = view.id
      }

      const uploadIds = (input.uploadIds || []).slice(0, 3)
      const referenceIds = (input.referenceIds || []).slice(0, 3)
      const hasCharRef = Boolean(input.sourceGameId && input.sourceCharacterId)

      if (uploadIds.length === 0 && referenceIds.length === 0 && !hasCharRef) {
        throw new Error('请先上传 1~3 张参考图，或选择已有参考图 / 角色定妆图。')
      }

      for (const uid of uploadIds) {
        const filePath = resolveUploadFilePath(scope, uid, uploadOptions)
        if (!fs.existsSync(filePath)) {
          throw new Error(`未找到上传文件 "${uid}"，请重新上传后再试。`)
        }
      }

      if (referenceIds.length > 0) {
        if (!existingId) {
          throw new Error('使用已保存参考图提取风格时必须指定 stylePackId。')
        }
        for (const refId of referenceIds) {
          if (!styleStore.readReferenceDataUrl(existingId, refId)) {
            throw new Error(`未找到参考图 "${refId}"。`)
          }
        }
      }

      return {
        title: existingName ? `提取参考风格设定：${existingName}` : '从参考图提取新风格包',
        target: {
          workshop: 'style',
          ...(existingId ? { assetId: existingId } : {}),
          step: 'configure',
        },
        input: {
          ...input,
          ...(existingId ? { stylePackId: existingId } : {}),
          uploadIds,
          referenceIds,
        },
        items: [{ key: 'extract', label: 'AI 提取风格规则' }],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)

      await helpers.runItem('extract', async (itemCtx) => {
        itemCtx.setProgress('正在分析参考图并提取视觉语法…')
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

        const uploadedPayloads: Array<{
          uploadId: string
          buffer: Buffer
          mimeType: string
          extension: string
          dataUrl: string
        }> = []
        const referenceImages: string[] = []

        for (const uid of (input.uploadIds || []).slice(0, 3)) {
          const loaded = readStyleUploadBuffer(helpers.scope, uid, uploadOptions)
          uploadedPayloads.push({ uploadId: uid, ...loaded })
          referenceImages.push(loaded.dataUrl)
        }

        if (input.stylePackId && referenceImages.length < 3) {
          for (const refId of input.referenceIds || []) {
            if (referenceImages.length >= 3) break
            const dataUrl = styleStore.readReferenceDataUrl(input.stylePackId, refId)
            if (dataUrl) referenceImages.push(dataUrl)
          }
        }

        if (referenceImages.length === 0 && input.sourceGameId && input.sourceCharacterId) {
          const charMaster = readCharacterMaster(input.sourceGameId, input.sourceCharacterId)
          if (charMaster) referenceImages.push(charMaster)
        }

        if (referenceImages.length === 0) {
          throw new Error('未能读取到任何有效参考图，请重新上传后再试。')
        }

        const existingView = input.stylePackId
          ? styleStore.getView(input.stylePackId, findReferencingGames)
          : null
        if (input.stylePackId && !existingView) {
          throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
        }

        const effectivePreferredRoute = existingView?.isChassisLocked
          ? existingView.fusion.artRoute
          : input.preferredArtRoute

        const extracted = await svc.extractStyleFromReferences({
          referenceImages,
          fusionNote: input.fusionNote,
          preferredArtRoute: effectivePreferredRoute,
          settings,
          signal: itemCtx.signal,
          callLabel: 'style-extract',
        })
        itemCtx.addCost(extracted.estimatedCostUsd)
        if (helpers.isCancelled()) return

        let targetPackId: string
        if (existingView) {
          const safeFusion = existingView.isChassisLocked
            ? { ...extracted.fusion, artRoute: existingView.fusion.artRoute }
            : extracted.fusion
          const safeTechSpecs = existingView.isChassisLocked
            ? {
                ...extracted.techSpecs,
                perspective: existingView.techSpecs.perspective,
                sourceRenderMode: existingView.techSpecs.sourceRenderMode,
              }
            : extracted.techSpecs

          const updated = styleStore.updateStylePack(
            existingView.id,
            {
              ...(input.name?.trim() ? { name: input.name.trim() } : {}),
              fusion: safeFusion,
              techSpecs: safeTechSpecs,
              bible: extracted.bible,
              lastAudit: null,
              sourceSummary: `AI 从 ${referenceImages.length} 张参考图提取风格语法`,
            },
            { referencedGames: findReferencingGames(existingView.id) },
            findReferencingGames
          )
          targetPackId = updated.id
        } else {
          const created = styleStore.createStylePack({
            name: input.name?.trim() || extracted.suggestedName,
            status: 'draft',
            fusion: extracted.fusion,
            techSpecs: extracted.techSpecs,
            bible: extracted.bible,
            sourceSummary: `AI 从 ${referenceImages.length} 张参考图提取风格语法`,
          })
          targetPackId = created.id
        }

        // Persist uploaded reference images idempotently under `reference:<refId>` slots
        const existingRefIds = new Set(
          styleStore.listReferences(targetPackId).map((ref) => ref.refId)
        )
        for (let idx = 0; idx < uploadedPayloads.length; idx++) {
          const up = uploadedPayloads[idx]
          const refId = sanitizeId(path.basename(up.uploadId, up.extension), 'ref', 48)
          if (existingRefIds.has(refId)) continue
          styleStore.addReferenceImage(
            targetPackId,
            {
              refId,
              buffer: up.buffer,
              mimeType: up.mimeType,
              extension: up.extension,
              label: `提取参考图 ${idx + 1}`,
            },
            findReferencingGames
          )
          existingRefIds.add(refId)
        }

        itemCtx.setVersionId(targetPackId)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 2. style.refine
  // --------------------------------------------------------------------------
  type StyleRefinePrepared = z.infer<typeof styleRefineInputSchema>

  const refineJob = defineJobKind<z.infer<typeof styleRefineInputSchema>, StyleRefinePrepared>({
    kind: 'style.refine',
    step: 'configure',
    input: styleRefineInputSchema,
    locks: (input) => [`style:${input.stylePackId}`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) {
        throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      }
      assertStepReady(STYLE_STEPS, view.progress, 'configure')

      return {
        title: `微调风格设定：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'configure' },
        input: { ...input, stylePackId: view.id },
        items: [{ key: 'refine', label: 'AI 精修风格圣经' }],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)

      await helpers.runItem('refine', async (itemCtx) => {
        const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
        if (!pack) {
          throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
        }
        itemCtx.setProgress('正在根据指令精修风格圣经…')
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const refined = await svc.refineStyleBibleWithInstruction({
          pack,
          instruction: input.instruction,
          settings,
          signal: itemCtx.signal,
          callLabel: 'style-refine',
        })
        itemCtx.addCost(refined.estimatedCostUsd)
        if (helpers.isCancelled()) return

        styleStore.updateStylePack(
          pack.id,
          { bible: refined.bible, lastAudit: null },
          { referencedGames: findReferencingGames(pack.id) },
          findReferencingGames
        )
      })
    },
  })

  // --------------------------------------------------------------------------
  // 3. style.benchmark (Wave 1: neutral_char -> Wave 2: parallel rest -> Wave 3: Vision Audit)
  // --------------------------------------------------------------------------
  interface StyleBenchmarkPrepared {
    stylePackId: string
    slots: StyleBenchmarkSlot[]
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
    sourceRefUploadId?: string | null
    sourceReferenceId?: string | null
    skipAudit?: boolean
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const benchmarkJob = defineJobKind<
    z.infer<typeof styleBenchmarkInputSchema>,
    StyleBenchmarkPrepared
  >({
    kind: 'style.benchmark',
    step: 'benchmark',
    input: styleBenchmarkInputSchema,
    locks: (input) =>
      input.slots.length === 1
        ? [`style:${input.stylePackId}/benchmarks/${input.slots[0]}`]
        : [`style:${input.stylePackId}/benchmarks`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) {
        throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      }
      assertStepReady(STYLE_STEPS, view.progress, 'benchmark')

      if (input.sourceRefUploadId) {
        const uploadPath = resolveUploadFilePath(scope, input.sourceRefUploadId, uploadOptions)
        if (!fs.existsSync(uploadPath)) {
          throw new Error(`未找到上传参考图 "${input.sourceRefUploadId}"，请重新上传后再试。`)
        }
      }
      if (input.sourceReferenceId) {
        if (!styleStore.readReferenceDataUrl(view.id, input.sourceReferenceId)) {
          throw new Error(`未找到参考图 "${input.sourceReferenceId}"。`)
        }
      }

      let resolvedSlots: StyleBenchmarkSlot[]
      if (input.slots && input.slots.length > 0) {
        resolvedSlots = orderBenchmarkSlots(input.slots)
      } else if (input.mode === 'full_4_panel') {
        const hasNeutral = Boolean(styleStore.readStyleAnchorDataUrl(view.id, 'neutral_char'))
        resolvedSlots =
          input.reuseExistingNeutral && hasNeutral
            ? ['scene_tile', 'prop_item', 'ui_frame']
            : ['neutral_char', 'scene_tile', 'prop_item', 'ui_frame']
      } else {
        resolvedSlots = ['neutral_char', 'contrast_char']
      }

      const customPrompts = sanitizeCustomPrompts(input.customPrompts)
      const imageSize: GeminiImageSize = input.imageSize ?? input.models?.imageSize ?? '1K'

      return {
        title:
          resolvedSlots.length === 1
            ? `生成风格试样（${STYLE_BENCHMARK_LABELS_ZH[resolvedSlots[0]]}）：${view.name}`
            : `生成风格试样（${resolvedSlots.length} 项）：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'benchmark' },
        input: {
          stylePackId: view.id,
          slots: resolvedSlots,
          ...(customPrompts ? { customPrompts } : {}),
          ...(input.sourceRefUploadId ? { sourceRefUploadId: input.sourceRefUploadId } : {}),
          ...(input.sourceReferenceId ? { sourceReferenceId: input.sourceReferenceId } : {}),
          ...(input.skipAudit ? { skipAudit: true } : {}),
          imageSize,
          ...(input.models ? { models: input.models } : {}),
        },
        items: resolvedSlots.map((slot) => ({
          key: slot,
          label: STYLE_BENCHMARK_LABELS_ZH[slot],
        })),
      }
    },
    narrowToItems: (input, itemKeys) => {
      const narrowed = orderBenchmarkSlots(itemKeys.filter(isStyleBenchmarkSlot))
      return {
        ...input,
        slots: narrowed.length > 0 ? narrowed : input.slots,
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)
      const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
      if (!pack) {
        throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      }
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

      let sourceRefDataUrl: string | null = null
      if (input.sourceRefUploadId) {
        sourceRefDataUrl = readStyleUploadBuffer(
          helpers.scope,
          input.sourceRefUploadId,
          uploadOptions
        ).dataUrl
      } else if (input.sourceReferenceId) {
        sourceRefDataUrl = styleStore.readReferenceDataUrl(pack.id, input.sourceReferenceId)
      }

      let neutralAnchorUrl = styleStore.readStyleAnchorDataUrl(pack.id, 'neutral_char')

      const scheduledSlots = input.slots.filter((slot) => Boolean(helpers.getItem(slot)))
      const wave1 = scheduledSlots.filter((slot) => slot === 'neutral_char')
      const wave2 = scheduledSlots.filter((slot) => slot !== 'neutral_char')

      const succeededSamples: Array<{
        slot: StyleBenchmarkSlot
        labelZh: string
        imageDataUrl: string
      }> = []

      const runSlot = async (
        slot: StyleBenchmarkSlot,
        opts: { useStyleAnchor: boolean }
      ): Promise<void> => {
        await helpers.runItem(slot, async (itemCtx) => {
          const labelZh = STYLE_BENCHMARK_LABELS_ZH[slot]
          const prompt =
            input.customPrompts?.[slot]?.trim() || DEFAULT_BENCHMARK_PROMPTS[slot].prompt
          itemCtx.setProgress(`正在生成${labelZh}…`)

          const prevInteractionId = itemCtx.getRecordedInteraction('benchmark-image')
          const res = await svc.generateSingleBenchmarkImage({
            pack,
            slot,
            subjectPrompt: prompt,
            imageSize: input.imageSize,
            styleAnchorDataUrl: opts.useStyleAnchor ? neutralAnchorUrl : null,
            sourceRefDataUrl: slot === 'neutral_char' ? sourceRefDataUrl : null,
            signal: itemCtx.signal,
            callLabel: 'benchmark-image',
          })

          if (!isResumedInteraction(prevInteractionId, res.interactionId)) {
            itemCtx.addCost(res.costUsd)
          }
          if (helpers.isCancelled()) return

          const saved = styleStore.saveBenchmarkVersion(
            pack.id,
            {
              slot,
              pngBuffer: dataUrlToBuffer(res.imageDataUrl),
              labelZh,
              prompt,
              jobId: helpers.job.id,
              interactionId: res.interactionId || undefined,
            },
            findReferencingGames
          )
          itemCtx.setVersionId(saved.version.id)
          if (slot === 'neutral_char') {
            neutralAnchorUrl = res.imageDataUrl
          }
          succeededSamples.push({ slot, labelZh, imageDataUrl: res.imageDataUrl })
        })
      }

      // Wave 1: Mint `neutral_char` first so Wave 2 slots inherit it as style-only anchor
      for (const slot of wave1) {
        if (helpers.isCancelled()) break
        await runSlot(slot, { useStyleAnchor: false })
      }

      // Wave 2: Generate remaining slots in parallel (global image lane concurrency capped by scheduler)
      if (wave2.length > 0 && !helpers.isCancelled()) {
        await Promise.all(wave2.map((slot) => runSlot(slot, { useStyleAnchor: true })))
      }

      // Wave 3: Non-fatal Gemini Vision consistency & anti-bleed audit
      const hasSkippedQuotaItems = helpers.job.items.some((item) => item.state === 'skipped')
      if (!input.skipAudit && !helpers.isCancelled() && !hasSkippedQuotaItems && succeededSamples.length > 0) {
        const auditMap = new Map<
          StyleBenchmarkSlot,
          { slot: StyleBenchmarkSlot; labelZh: string; imageDataUrl: string }
        >()
        if (neutralAnchorUrl && !succeededSamples.some((s) => s.slot === 'neutral_char')) {
          auditMap.set('neutral_char', {
            slot: 'neutral_char',
            labelZh: STYLE_BENCHMARK_LABELS_ZH.neutral_char,
            imageDataUrl: neutralAnchorUrl,
          })
        }
        for (const sample of succeededSamples) {
          auditMap.set(sample.slot, sample)
        }
        if (auditMap.size < 2) {
          for (const candidate of STYLE_BENCHMARK_SLOTS) {
            if (auditMap.has(candidate)) continue
            const existingUrl = styleStore.readStyleAnchorDataUrl(pack.id, candidate)
            if (existingUrl) {
              auditMap.set(candidate, {
                slot: candidate,
                labelZh: STYLE_BENCHMARK_LABELS_ZH[candidate],
                imageDataUrl: existingUrl,
              })
              if (auditMap.size >= 2) break
            }
          }
        }

        const auditSamples = Array.from(auditMap.values())
        if (auditSamples.length >= 2) {
          try {
            helpers.reportProgress('正在执行风格一致性与防抄视觉审计…')
            const latestPack = styleStore.loadStylePack(pack.id, findReferencingGames) || pack
            const auditRes = await svc.auditStyleBenchmarks({
              pack: latestPack,
              samples: auditSamples,
              settings,
              signal: helpers.signal,
              callLabel: 'style-audit',
            })
            if (auditRes.estimatedCostUsd > 0) {
              helpers.recordCost(auditRes.estimatedCostUsd)
            }
            if (!helpers.isCancelled()) {
              styleStore.updateStylePack(
                pack.id,
                { lastAudit: auditRes.audit },
                { referencedGames: findReferencingGames(pack.id) },
                findReferencingGames
              )
            }
          } catch (auditErr) {
            if (isAbortError(auditErr) || helpers.isCancelled()) throw auditErr
            console.warn(
              `[styleJobs] auditStyleBenchmarks skipped (non-fatal): ${formatGeminiError(auditErr)}`
            )
          }
        }
      }
    },
  })

  return {
    extract: extractJob,
    refine: refineJob,
    benchmark: benchmarkJob,
  }
}

export type StyleJobKinds = ReturnType<typeof createStyleJobKinds>

export function registerStyleJobKinds(
  engine: JobEngine = jobEngine,
  deps: StyleJobsDeps = {}
): StyleJobKinds {
  const kinds = createStyleJobKinds(deps)
  engine.register(kinds.extract)
  engine.register(kinds.refine)
  engine.register(kinds.benchmark)
  return kinds
}

/** Default registered Style Lab job kinds bound to the process-wide `jobEngine`. */
export const styleJobKinds = registerStyleJobKinds(jobEngine)
