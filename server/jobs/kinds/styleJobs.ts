/**
 * Background job kind definitions for Style Lab AI operations (persisted under `styles/_jobs/`):
 * - `style.extract`   (lock `style:<id>` or `style:__extract_new__`) — 1–10 refs, auto category guess, incremental locked-tag preservation
 * - `style.refine`    (lock `style:<id>`) — natural-language tag refinement preserving locked tags
 * - `style.iterate`   (lock `style:<id>/iterate`) — tag-only restoration loop (1 category -> 2 fixed subjects; multi-category -> 1/category) + Gemini 8-dim review + CSD same-category scoring
 * - `style.benchmark` (lock `style:<id>/benchmarks` or `style:<id>/benchmarks/<slot>`) — 7-slot benchmark suite + dual-route Vision audit + CSD per-slot scoring
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, STYLE_STEPS } from '../../../shared/pipelines.js'
import {
  DEFAULT_ITERATION_SUBJECTS,
  STYLE_BENCHMARK_META_BY_SLOT,
  STYLE_CATEGORY_BY_ID,
} from '../../../shared/styleTagPresets.js'
import type {
  GeminiImageSize,
  ModelSettings,
  StyleAssetCategory,
  StyleBenchmarkCsdScore,
  StyleBenchmarkSlot,
  StyleCsdScoreStatus,
  StyleIterationRound,
  StyleIterationSample,
  StylePackRefInfo,
  StyleReferenceCategory,
} from '../../../shared/types.js'
import { resolveModelSettings } from '../../config.js'
import {
  benchmarkSlotSchema,
  idSchema,
  modelSettingsOverrideSchema,
  styleAssetCategorySchema,
  styleReferenceCategorySchema,
  uploadIdSchema,
} from '../../schemas/common.js'
import { formatGeminiError, toDataUrl } from '../../services/geminiClient.js'
import {
  auditStyleBenchmarks,
  evaluateIterationRound,
  extractStyleFromReferences,
  generateIterationSampleImage,
  generateSingleBenchmarkImage,
  MAX_STYLE_EXTRACT_REFERENCES,
  refineStyleTagsWithInstruction,
} from '../../services/styleDirector.js'
import { scoreImageAgainstReferences } from '../../services/styleSimilarity.js'
import {
  decodeDataUrl as dataUrlToBuffer,
  sanitizeId,
  type UploadStorageOptions,
} from '../../storage/fsUtils.js'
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
import {
  assertUploadExists,
  isResumedInteraction,
  readUploadFileDetails as readStyleUploadBuffer,
} from '../jobHelpers.js'

const stylePackIdSchema = idSchema('风格包 ID')

export interface StyleJobServices {
  extractStyleFromReferences: typeof extractStyleFromReferences
  refineStyleTagsWithInstruction: typeof refineStyleTagsWithInstruction
  generateIterationSampleImage: typeof generateIterationSampleImage
  evaluateIterationRound: typeof evaluateIterationRound
  generateSingleBenchmarkImage: typeof generateSingleBenchmarkImage
  auditStyleBenchmarks: typeof auditStyleBenchmarks
  scoreImageAgainstReferences: typeof scoreImageAgainstReferences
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
  refineStyleTagsWithInstruction,
  generateIterationSampleImage,
  evaluateIterationRound,
  generateSingleBenchmarkImage,
  auditStyleBenchmarks,
  scoreImageAgainstReferences,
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

function isPixelCategorySample(
  artRoute: 'hd_2d' | 'pixel',
  portraitRoute: 'match_game' | 'hd_illustration',
  category: StyleAssetCategory
): boolean {
  if (artRoute !== 'pixel') return false
  if (category === 'portrait' && portraitRoute === 'hd_illustration') return false
  return true
}

// ============================================================================
// Input Schemas (exported for reuse in `trpc/routers/styles.ts`)
// ============================================================================

export const styleExtractInputSchema = z.object({
  stylePackId: stylePackIdSchema.optional(),
  name: z.string().trim().max(120).optional(),
  uploadIds: z.array(uploadIdSchema).max(MAX_STYLE_EXTRACT_REFERENCES).optional(),
  uploadCategories: z.record(z.string(), styleReferenceCategorySchema).optional(),
  referenceIds: z.array(z.string().trim().min(1).max(64)).max(MAX_STYLE_EXTRACT_REFERENCES).optional(),
  sourceGameId: z.string().trim().min(1).max(64).optional(),
  sourceCharacterId: z.string().trim().min(1).max(64).optional(),
  note: z.string().max(1000).optional(),
  incremental: z.boolean().optional(),
  preferredArtRoute: z.enum(['hd_2d', 'pixel']).optional(),
  models: modelSettingsOverrideSchema,
})

export const styleRefineInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  instruction: z.string().trim().min(1, '请输入风格微调指令。').max(1000),
  models: modelSettingsOverrideSchema,
})

export const styleIterateInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  categories: z.array(styleAssetCategorySchema).min(1, '请至少选择一个打磨品类。').max(6),
  customSubjects: z.record(z.string(), z.string().max(1000)).optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

export const styleBenchmarkInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  mode: z.enum(['character_pair', 'full_7_panel']).optional(),
  slots: z.array(benchmarkSlotSchema).min(1).max(7).optional(),
  customPrompts: z.record(z.string(), z.string().max(1000)).optional(),
  reuseExistingNeutral: z.boolean().optional(),
  skipAudit: z.boolean().optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

// ============================================================================
// Factory for All 4 Style Lab Job Kinds
// ============================================================================

export function createStyleJobKinds(deps: StyleJobsDeps = {}) {
  const styleStore = deps.styleStore ?? defaultStyleStore
  const findReferencingGames = deps.findGamesReferencingStylePack ?? findGamesReferencingStylePack
  const readCharacterMaster = deps.readCharacterMasterDataUrl ?? defaultReadCharacterMasterDataUrl
  const uploadOptions = deps.uploadOptions
  const svc: StyleJobServices = { ...DEFAULT_STYLE_JOB_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. style.extract (<= 10 references, auto category guess, incremental locked-tag preservation)
  // --------------------------------------------------------------------------
  type StyleExtractPrepared = z.infer<typeof styleExtractInputSchema>

  const extractJob = defineJobKind<z.infer<typeof styleExtractInputSchema>, StyleExtractPrepared>({
    kind: 'style.extract',
    step: 'start',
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
        assertStepReady(STYLE_STEPS, view.progress, 'start')
        existingName = view.name
        existingId = view.id
      }

      const uploadIds = (input.uploadIds || []).slice(0, MAX_STYLE_EXTRACT_REFERENCES)
      const referenceIds = (input.referenceIds || []).slice(0, MAX_STYLE_EXTRACT_REFERENCES)
      const hasCharRef = Boolean(input.sourceGameId && input.sourceCharacterId)

      if (uploadIds.length === 0 && referenceIds.length === 0 && !hasCharRef) {
        throw new Error('请先上传 1~10 张参考图，或选择已保存的参考图 / 角色定妆图。')
      }

      for (const uid of uploadIds) {
        assertUploadExists(scope, uid, uploadOptions)
      }

      if (referenceIds.length > 0) {
        if (!existingId) {
          throw new Error('使用已保存参考图反推时必须指定 stylePackId。')
        }
        for (const refId of referenceIds) {
          if (!styleStore.readReferenceDataUrl(existingId, refId)) {
            throw new Error(`未找到参考图 "${refId}"。`)
          }
        }
      }

      return {
        title: input.incremental
          ? `增量反推风格标签：${existingName || '风格包'}`
          : existingName
            ? `反推风格标签：${existingName}`
            : '从参考图反推新风格包',
        target: {
          workshop: 'style',
          ...(existingId ? { assetId: existingId } : {}),
          step: 'start',
        },
        input: {
          ...input,
          ...(existingId ? { stylePackId: existingId } : {}),
          uploadIds,
          referenceIds,
        },
        items: [{ key: 'extract', label: 'AI 反推画风标签与品类' }],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)

      await helpers.runItem('extract', async (itemCtx) => {
        itemCtx.setProgress('正在压缩参考图并反推 8 维度风格标签…')
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

        const existingView = input.stylePackId
          ? styleStore.getView(input.stylePackId, findReferencingGames)
          : null
        if (input.stylePackId && !existingView) {
          throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
        }

        const existingRefMap = new Map(
          (existingView?.references || []).map((r) => [r.refId, r])
        )

        const refEntries: Array<{
          source: 'upload' | 'saved' | 'character'
          uploadId?: string
          refId?: string
          buffer?: Buffer
          mimeType?: string
          extension?: string
          label: string
          category: StyleReferenceCategory
          dataUrl: string
        }> = []

        for (let idx = 0; idx < (input.uploadIds || []).length; idx++) {
          if (refEntries.length >= MAX_STYLE_EXTRACT_REFERENCES) break
          const uid = input.uploadIds![idx]
          const loaded = readStyleUploadBuffer(helpers.scope, uid, uploadOptions)
          const refId = sanitizeId(path.basename(uid, loaded.extension), 'ref', 48)
          const userCat = input.uploadCategories?.[uid] ?? 'auto'
          refEntries.push({
            source: 'upload',
            uploadId: uid,
            refId,
            buffer: loaded.buffer,
            mimeType: loaded.mimeType,
            extension: loaded.extension,
            label: `参考图 ${refEntries.length + 1}`,
            category: userCat,
            dataUrl: loaded.dataUrl,
          })
        }

        if (input.stylePackId) {
          for (const refId of input.referenceIds || []) {
            if (refEntries.length >= MAX_STYLE_EXTRACT_REFERENCES) break
            const dataUrl = styleStore.readReferenceDataUrl(input.stylePackId, refId)
            if (!dataUrl) continue
            const meta = existingRefMap.get(refId)
            refEntries.push({
              source: 'saved',
              refId,
              label: meta?.label || refId,
              category: meta?.category || 'auto',
              dataUrl,
            })
          }
        }

        if (refEntries.length === 0 && input.sourceGameId && input.sourceCharacterId) {
          const charMaster = readCharacterMaster(input.sourceGameId, input.sourceCharacterId)
          if (charMaster) {
            refEntries.push({
              source: 'character',
              label: '角色定妆图',
              category: 'character',
              dataUrl: charMaster,
            })
          }
        }

        if (refEntries.length === 0) {
          throw new Error('未能读取到任何有效参考图，请重新上传后再试。')
        }

        const effectivePreferredRoute = existingView?.isChassisLocked
          ? existingView.techSpecs.artRoute
          : input.preferredArtRoute

        const hasLockedTags = Boolean(existingView?.tags.some((t) => t.locked))
        const isIncremental = Boolean(input.incremental || hasLockedTags)

        const extracted = await svc.extractStyleFromReferences({
          references: refEntries.map((r) => ({
            dataUrl: r.dataUrl,
            category: r.category,
            label: r.label,
          })),
          note: input.note,
          preferredArtRoute: effectivePreferredRoute,
          existingTags: existingView?.tags,
          existingExcludedContentTags: existingView?.excludedContentTags,
          incremental: isIncremental,
          settings,
          signal: itemCtx.signal,
          callLabel: 'style-extract',
        })
        itemCtx.addCost(extracted.estimatedCostUsd)
        if (helpers.isCancelled()) return

        const guessedCatByIdx = new Map<number, StyleAssetCategory>(
          extracted.referenceCategories.map((rc) => [rc.refIndex, rc.category])
        )

        let targetPackId: string
        if (existingView) {
          const safeTechSpecs = existingView.isChassisLocked
            ? {
                ...extracted.techSpecs,
                artRoute: existingView.techSpecs.artRoute,
                perspective: existingView.techSpecs.perspective,
                sourceRenderMode: existingView.techSpecs.sourceRenderMode,
              }
            : extracted.techSpecs

          const updated = styleStore.updateStylePack(
            existingView.id,
            {
              ...(input.name?.trim() ? { name: input.name.trim() } : {}),
              techSpecs: safeTechSpecs,
              tags: extracted.tags,
              excludedContentTags: extracted.excludedContentTags,
              lastAudit: null,
              sourceSummary: isIncremental
                ? `增量反推 ${refEntries.length} 张参考图（保留锁定标签）`
                : `AI 从 ${refEntries.length} 张参考图反推风格标签`,
            },
            { referencedGames: findReferencingGames(existingView.id) },
            findReferencingGames
          )
          targetPackId = updated.id
        } else {
          const created = styleStore.createStylePack({
            name: input.name?.trim() || extracted.suggestedName,
            status: 'draft',
            techSpecs: extracted.techSpecs,
            tags: extracted.tags,
            excludedContentTags: extracted.excludedContentTags,
            sourceSummary: `AI 从 ${refEntries.length} 张参考图反推风格标签`,
          })
          targetPackId = created.id
        }

        // Persist uploaded references with AI-guessed categories & update existing 'auto' references
        const existingRefIds = new Set(
          styleStore.listReferences(targetPackId).map((ref) => ref.refId)
        )
        const categoryUpdates: Record<string, StyleReferenceCategory> = {}

        for (let idx = 0; idx < refEntries.length; idx++) {
          const entry = refEntries[idx]
          const resolvedCategory: StyleReferenceCategory =
            entry.category !== 'auto'
              ? entry.category
              : guessedCatByIdx.get(idx) ?? 'character'

          if (entry.source === 'upload' && entry.buffer && entry.refId) {
            if (!existingRefIds.has(entry.refId)) {
              styleStore.addReferenceImage(
                targetPackId,
                {
                  refId: entry.refId,
                  buffer: entry.buffer,
                  mimeType: entry.mimeType,
                  extension: entry.extension,
                  label: entry.label,
                  category: resolvedCategory,
                },
                findReferencingGames
              )
              existingRefIds.add(entry.refId)
            } else {
              categoryUpdates[entry.refId] = resolvedCategory
            }
          } else if (entry.source === 'saved' && entry.refId && entry.category === 'auto') {
            categoryUpdates[entry.refId] = resolvedCategory
          }
        }

        if (Object.keys(categoryUpdates).length > 0) {
          styleStore.updateReferenceCategoriesBatch(
            targetPackId,
            categoryUpdates,
            findReferencingGames
          )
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
    step: 'start',
    input: styleRefineInputSchema,
    locks: (input) => [`style:${input.stylePackId}`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) {
        throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      }
      assertStepReady(STYLE_STEPS, view.progress, 'start')

      return {
        title: `AI 微调风格标签：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'start' },
        input: { ...input, stylePackId: view.id },
        items: [{ key: 'refine', label: 'AI 精修风格标签' }],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)

      await helpers.runItem('refine', async (itemCtx) => {
        const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
        if (!pack) {
          throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
        }
        itemCtx.setProgress('正在根据指令微调未锁定标签…')
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const refined = await svc.refineStyleTagsWithInstruction({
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
          {
            tags: refined.tags,
            excludedContentTags: refined.excludedContentTags,
            lastAudit: null,
          },
          { referencedGames: findReferencingGames(pack.id) },
          findReferencingGames
        )
      })
    },
  })

  // --------------------------------------------------------------------------
  // 3. style.iterate (Tag-only restoration round: single focus = 2 subjects, mixed = 1/category)
  // --------------------------------------------------------------------------
  interface PlannedIterationSample {
    key: string
    category: StyleAssetCategory
    labelZh: string
    subjectPrompt: string
  }

  interface StyleIteratePrepared {
    stylePackId: string
    roundId: string
    roundNumber: number
    categories: StyleAssetCategory[]
    plannedSamples: PlannedIterationSample[]
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const iterateJob = defineJobKind<z.infer<typeof styleIterateInputSchema>, StyleIteratePrepared>({
    kind: 'style.iterate',
    step: 'iterate',
    input: styleIterateInputSchema,
    locks: (input) => [`style:${input.stylePackId}/iterate`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) {
        throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      }
      assertStepReady(STYLE_STEPS, view.progress, 'iterate')

      const categories = Array.from(new Set(input.categories))
      if (categories.length === 0) {
        throw new Error('请至少选择一个要打磨的品类。')
      }

      const plannedSamples: PlannedIterationSample[] = []
      if (categories.length === 1) {
        const cat = categories[0]
        const [subjA, subjB] = DEFAULT_ITERATION_SUBJECTS[cat]
        plannedSamples.push(
          {
            key: subjA.key,
            category: cat,
            labelZh: subjA.labelZh,
            subjectPrompt: input.customSubjects?.[subjA.key]?.trim() || subjA.promptEn,
          },
          {
            key: subjB.key,
            category: cat,
            labelZh: subjB.labelZh,
            subjectPrompt: input.customSubjects?.[subjB.key]?.trim() || subjB.promptEn,
          }
        )
      } else {
        for (const cat of categories) {
          const [subjA] = DEFAULT_ITERATION_SUBJECTS[cat]
          plannedSamples.push({
            key: subjA.key,
            category: cat,
            labelZh: subjA.labelZh,
            subjectPrompt: input.customSubjects?.[subjA.key]?.trim() || subjA.promptEn,
          })
        }
      }

      const roundNumber = (view.iterations?.length ?? 0) + 1
      const roundId = `r${roundNumber}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`
      const catNames = categories.map((c) => STYLE_CATEGORY_BY_ID[c].shortLabel).join('+')
      const imageSize: GeminiImageSize = input.imageSize ?? '1K'

      return {
        title: `还原打磨 #${roundNumber}（${catNames}）：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'iterate' },
        input: {
          stylePackId: view.id,
          roundId,
          roundNumber,
          categories,
          plannedSamples,
          imageSize,
          ...(input.models ? { models: input.models } : {}),
        },
        items: [
          ...plannedSamples.map((s) => ({ key: s.key, label: s.labelZh })),
          { key: 'evaluate', label: 'Gemini 分维打分 + CSD 相似度' },
        ],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)
      const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
      if (!pack) {
        throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      }
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

      const generatedByKey = new Map<
        string,
        {
          plan: PlannedIterationSample
          imageDataUrl: string
          pngBuffer: Buffer
          versionId: string
          slot: string
          imageUrl: string
          costUsd: number
        }
      >()

      // Wave 1: Generate tag-only restoration samples in parallel
      await Promise.all(
        input.plannedSamples.map(async (plan) => {
          if (!helpers.getItem(plan.key)) return
          await helpers.runItem(plan.key, async (itemCtx) => {
            itemCtx.setProgress(`正在仅用标签生成 ${plan.labelZh}…`)
            const prevId = itemCtx.getRecordedInteraction(`iterate-${plan.key}`)
            const res = await svc.generateIterationSampleImage({
              pack,
              category: plan.category,
              subjectPrompt: plan.subjectPrompt,
              imageSize: input.imageSize,
              signal: itemCtx.signal,
              callLabel: `iterate-${plan.key}`,
            })
            if (!isResumedInteraction(prevId, res.interactionId)) {
              itemCtx.addCost(res.costUsd)
            }
            if (helpers.isCancelled()) return

            const pngBuffer = dataUrlToBuffer(res.imageDataUrl)
            const saved = styleStore.saveIterationSampleImage(pack.id, {
              roundId: input.roundId,
              sampleKey: plan.key,
              category: plan.category,
              labelZh: plan.labelZh,
              subjectPrompt: plan.subjectPrompt,
              pngBuffer,
              jobId: helpers.job.id,
              interactionId: res.interactionId || undefined,
            })
            itemCtx.setVersionId(saved.version.id)
            generatedByKey.set(plan.key, {
              plan,
              imageDataUrl: res.imageDataUrl,
              pngBuffer,
              versionId: saved.version.id,
              slot: saved.slot,
              imageUrl: saved.imageUrl,
              costUsd: res.costUsd,
            })
          })
        })
      )

      if (helpers.isCancelled()) return
      const generatedList = input.plannedSamples
        .map((p) => generatedByKey.get(p.key))
        .filter((x): x is NonNullable<typeof x> => Boolean(x))

      if (generatedList.length === 0) {
        throw new Error('本轮没有成功生成任何候选图，请检查网络或配额后重试。')
      }

      // Wave 2: Gemini 8-dimension evaluation + CSD same-category scoring
      await helpers.runItem('evaluate', async (itemCtx) => {
        itemCtx.setProgress('正在对比参考图进行 8 维度打分并计算 CSD 相似度…')
        const allRefs = styleStore.readReferenceBuffers(pack.id)
        const previousRounds = pack.iterations || []

        const evalRes = await svc.evaluateIterationRound({
          pack,
          categories: input.categories,
          references: allRefs.map((r) => ({
            label: r.label,
            category: r.category,
            dataUrl: r.dataUrl,
          })),
          samples: generatedList.map((g) => ({
            key: g.plan.key,
            category: g.plan.category,
            labelZh: g.plan.labelZh,
            imageDataUrl: g.imageDataUrl,
          })),
          previousRounds,
          settings,
          signal: itemCtx.signal,
          callLabel: 'iterate-eval',
        })
        itemCtx.addCost(evalRes.estimatedCostUsd)
        if (helpers.isCancelled()) return

        // Find last scored CSD per category to compute trend delta
        const lastCsdByCategory = new Map<StyleAssetCategory, number>()
        for (const prev of previousRounds) {
          for (const s of prev.samples) {
            if (typeof s.csdScore === 'number') {
              lastCsdByCategory.set(s.category, s.csdScore)
            }
          }
        }
        const prevOverallCsd = [...previousRounds]
          .reverse()
          .find((r) => typeof r.csdAvgScore === 'number')?.csdAvgScore

        const samples: StyleIterationSample[] = []
        const scoredValues: number[] = []
        let firstCsdError: string | null = null
        let sawDisabled = false
        let sawNoRefs = false

        for (const g of generatedList) {
          const sameCatRefs = allRefs.filter((r) => r.category === g.plan.category)
          const csdRes = await svc.scoreImageAgainstReferences({
            candidateBuffer: g.pngBuffer,
            referenceBuffers: sameCatRefs.map((r) => ({
              buffer: r.buffer,
              hintExt: r.extension,
            })),
            isPixel: isPixelCategorySample(
              pack.techSpecs.artRoute,
              pack.techSpecs.portraitRoute,
              g.plan.category
            ),
            signal: itemCtx.signal,
          })

          let delta: number | null = null
          if (csdRes.status === 'scored' && typeof csdRes.score === 'number') {
            scoredValues.push(csdRes.score)
            const prevCatScore = lastCsdByCategory.get(g.plan.category)
            if (typeof prevCatScore === 'number') {
              delta = csdRes.score - prevCatScore
            }
          } else if (csdRes.status === 'failed' && csdRes.error) {
            firstCsdError = firstCsdError ?? csdRes.error
          } else if (csdRes.status === 'disabled') {
            sawDisabled = true
          } else if (csdRes.status === 'no_category_refs') {
            sawNoRefs = true
          }

          samples.push({
            key: g.plan.key,
            category: g.plan.category,
            labelZh: g.plan.labelZh,
            subjectPrompt: g.plan.subjectPrompt,
            versionId: g.versionId,
            slot: g.slot,
            imageUrl: g.imageUrl,
            csdScore: csdRes.score,
            csdDelta: delta,
            csdRefCount: csdRes.refCount,
            csdStatus: csdRes.status,
            csdError: csdRes.error ?? null,
          })
        }

        const csdAvgScore =
          scoredValues.length > 0
            ? Math.round(scoredValues.reduce((a, b) => a + b, 0) / scoredValues.length)
            : null
        const csdDelta =
          csdAvgScore !== null && typeof prevOverallCsd === 'number'
            ? csdAvgScore - prevOverallCsd
            : null
        const csdStatus: StyleCsdScoreStatus =
          scoredValues.length > 0
            ? 'scored'
            : firstCsdError
              ? 'failed'
              : sawDisabled
                ? 'disabled'
                : sawNoRefs
                  ? 'no_category_refs'
                  : 'no_category_refs'

        const roundCost =
          generatedList.reduce((sum, g) => sum + g.costUsd, 0) + evalRes.estimatedCostUsd

        const round: StyleIterationRound = {
          id: input.roundId,
          roundNumber: input.roundNumber,
          createdAt: new Date().toISOString(),
          categories: input.categories,
          tagsSnapshot: pack.tags.map((t) => ({
            ...t,
            ...(t.categories ? { categories: [...t.categories] } : {}),
          })),
          excludedContentSnapshot: [...pack.excludedContentTags],
          samples,
          overallScore: evalRes.overallScore,
          dimensionScores: evalRes.dimensionScores,
          summary: evalRes.summary,
          suggestions: evalRes.suggestions,
          csdAvgScore,
          csdDelta,
          csdStatus,
          csdError: firstCsdError,
          costUsd: Number(roundCost.toFixed(4)),
        }

        styleStore.appendIterationRound(pack.id, round, findReferencingGames)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 4. style.benchmark (7 slots: Wave 1 neutral_char -> Wave 2 parallel rest -> Wave 3 Vision + CSD Audit)
  // --------------------------------------------------------------------------
  interface StyleBenchmarkPrepared {
    stylePackId: string
    slots: StyleBenchmarkSlot[]
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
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

      let resolvedSlots: StyleBenchmarkSlot[]
      if (input.slots && input.slots.length > 0) {
        resolvedSlots = orderBenchmarkSlots(input.slots)
      } else if (input.mode === 'character_pair') {
        resolvedSlots = ['neutral_char', 'contrast_char']
      } else {
        const hasNeutral = Boolean(styleStore.readStyleAnchorDataUrl(view.id, 'neutral_char'))
        resolvedSlots =
          input.reuseExistingNeutral && hasNeutral
            ? STYLE_BENCHMARK_SLOTS.filter((s) => s !== 'neutral_char')
            : orderBenchmarkSlots(STYLE_BENCHMARK_SLOTS)
      }

      const customPrompts = sanitizeCustomPrompts(input.customPrompts)
      const imageSize: GeminiImageSize = input.imageSize ?? input.models?.imageSize ?? '1K'

      return {
        title:
          resolvedSlots.length === 1
            ? `生成风格试样（${STYLE_BENCHMARK_LABELS_ZH[resolvedSlots[0]]}）：${view.name}`
            : `生成风格试样（${resolvedSlots.length} 格）：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'benchmark' },
        input: {
          stylePackId: view.id,
          slots: resolvedSlots,
          ...(customPrompts ? { customPrompts } : {}),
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
      const allRefs = styleStore.readReferenceBuffers(pack.id)

      let neutralAnchorUrl = styleStore.readStyleAnchorDataUrl(pack.id, 'neutral_char')
      const scheduledSlots = input.slots.filter((slot) => Boolean(helpers.getItem(slot)))
      const wave1 = scheduledSlots.filter((slot) => slot === 'neutral_char')
      const wave2 = scheduledSlots.filter((slot) => slot !== 'neutral_char')

      const succeededSamples: Array<{
        slot: StyleBenchmarkSlot
        labelZh: string
        imageDataUrl: string
        pngBuffer: Buffer
      }> = []

      const runSlot = async (
        slot: StyleBenchmarkSlot,
        opts: { allowNeutralAnchor: boolean }
      ): Promise<void> => {
        await helpers.runItem(slot, async (itemCtx) => {
          const meta = STYLE_BENCHMARK_META_BY_SLOT[slot]
          const labelZh = meta.labelZh
          const prompt = input.customPrompts?.[slot]?.trim() || meta.defaultPromptEn
          itemCtx.setProgress(`正在生成${labelZh}…`)

          // Select up to 3 same-category uploaded references (except contrast_char, which uses neutral anchor to test anti-copy)
          const sameCatRefs =
            slot === 'contrast_char'
              ? []
              : allRefs
                  .filter((r) => r.category === meta.category)
                  .slice(0, 3)
                  .map((r) => r.dataUrl)

          const prevInteractionId = itemCtx.getRecordedInteraction('benchmark-image')
          const res = await svc.generateSingleBenchmarkImage({
            pack,
            slot,
            subjectPrompt: prompt,
            imageSize: input.imageSize,
            categoryRefDataUrls: sameCatRefs,
            styleAnchorDataUrl: opts.allowNeutralAnchor ? neutralAnchorUrl : null,
            signal: itemCtx.signal,
            callLabel: 'benchmark-image',
          })

          if (!isResumedInteraction(prevInteractionId, res.interactionId)) {
            itemCtx.addCost(res.costUsd)
          }
          if (helpers.isCancelled()) return

          const pngBuffer = dataUrlToBuffer(res.imageDataUrl)
          const saved = styleStore.saveBenchmarkVersion(
            pack.id,
            {
              slot,
              pngBuffer,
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
          succeededSamples.push({ slot, labelZh, imageDataUrl: res.imageDataUrl, pngBuffer })
        })
      }

      // Wave 1: Mint `neutral_char` first so Wave 2 slots can fall back to it when a category has no uploaded refs
      for (const slot of wave1) {
        if (helpers.isCancelled()) break
        await runSlot(slot, { allowNeutralAnchor: false })
      }

      // Wave 2: Generate remaining slots in parallel (image lane concurrency throttled by scheduler)
      if (wave2.length > 0 && !helpers.isCancelled()) {
        await Promise.all(wave2.map((slot) => runSlot(slot, { allowNeutralAnchor: true })))
      }

      // Wave 3: Non-fatal Gemini Vision audit + CSD per-slot same-category scoring
      const hasSkippedQuotaItems = helpers.job.items.some((item) => item.state === 'skipped')
      if (
        !input.skipAudit &&
        !helpers.isCancelled() &&
        !hasSkippedQuotaItems &&
        succeededSamples.length > 0
      ) {
        const auditMap = new Map<
          StyleBenchmarkSlot,
          { slot: StyleBenchmarkSlot; labelZh: string; imageDataUrl: string; pngBuffer: Buffer }
        >()
        for (const sample of succeededSamples) {
          auditMap.set(sample.slot, sample)
        }
        for (const candidate of STYLE_BENCHMARK_SLOTS) {
          if (auditMap.has(candidate)) continue
          const existingUrl = styleStore.readStyleAnchorDataUrl(pack.id, candidate)
          if (existingUrl) {
            auditMap.set(candidate, {
              slot: candidate,
              labelZh: STYLE_BENCHMARK_LABELS_ZH[candidate],
              imageDataUrl: existingUrl,
              pngBuffer: dataUrlToBuffer(existingUrl),
            })
          }
        }

        const auditSamples = Array.from(auditMap.values())
        if (auditSamples.length >= 2) {
          try {
            helpers.reportProgress('正在执行跨品类风格体检与 CSD 相似度打分…')
            const latestPack = styleStore.loadStylePack(pack.id, findReferencingGames) || pack
            const auditRes = await svc.auditStyleBenchmarks({
              pack: latestPack,
              samples: auditSamples.map((s) => ({
                slot: s.slot,
                labelZh: s.labelZh,
                imageDataUrl: s.imageDataUrl,
              })),
              settings,
              signal: helpers.signal,
              callLabel: 'style-audit',
            })
            if (auditRes.estimatedCostUsd > 0) {
              helpers.recordCost(auditRes.estimatedCostUsd)
            }

            // Compute CSD same-category score for every present slot
            const csdScores: StyleBenchmarkCsdScore[] = []
            let firstCsdError: string | null = null
            for (const s of auditSamples) {
              const slotCat = STYLE_BENCHMARK_META_BY_SLOT[s.slot].category
              const sameCatRefs = allRefs.filter((r) => r.category === slotCat)
              const csdRes = await svc.scoreImageAgainstReferences({
                candidateBuffer: s.pngBuffer,
                referenceBuffers: sameCatRefs.map((r) => ({
                  buffer: r.buffer,
                  hintExt: r.extension,
                })),
                isPixel: isPixelCategorySample(
                  latestPack.techSpecs.artRoute,
                  latestPack.techSpecs.portraitRoute,
                  slotCat
                ),
                signal: helpers.signal,
              })
              if (csdRes.status === 'failed' && csdRes.error) {
                firstCsdError = firstCsdError ?? csdRes.error
              }
              csdScores.push({
                slot: s.slot,
                category: slotCat,
                score: csdRes.score,
                refCount: csdRes.refCount,
                status: csdRes.status,
                error: csdRes.error ?? null,
              })
            }

            if (!helpers.isCancelled()) {
              styleStore.updateStylePack(
                pack.id,
                {
                  lastAudit: {
                    ...auditRes.audit,
                    csdScores,
                    csdError: firstCsdError,
                  },
                },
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
    iterate: iterateJob,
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
  engine.register(kinds.iterate)
  engine.register(kinds.benchmark)
  return kinds
}

/** Default registered Style Lab job kinds bound to the process-wide `jobEngine`. */
export const styleJobKinds = registerStyleJobKinds(jobEngine)
