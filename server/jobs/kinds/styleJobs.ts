/**
 * Background job kind definitions for all 8 Style Lab AI operations (persisted under `styles/_jobs/`):
 * - `style.extract`     (lock `style:<id>` or `style:__extract_new__`) — 1–10 refs, auto category guess, incremental locked-tag preservation
 * - `style.refine`      (lock `style:<id>`) — natural-language tag refinement preserving locked tags
 * - `style.iterate`     (lock `style:<id>/iterate`) — tag-only restoration loop (1 category -> 2 fixed subjects; multi-category -> 1/category) + Gemini 8-dim review + CSD same-category scoring
 * - `style.benchmark`   (lock `style:<id>/benchmarks` or `style:<id>/benchmarks/<slot>`) — 7-slot benchmark suite + dual-route Vision audit + CSD per-slot scoring
 * - `style.brainstorm`  (lock `style:<id>`) — no-ref 1-sentence start generating 4 distinct style directions + rendered previews
 * - `style.explore`     (lock `style:<id>/iterate`) — controlled 1–2 unlocked dimension micro-variants on fixed subject (👍/👎 taste tuning)
 * - `style.autoIterate` (lock `style:<id>`) — end-to-end Auto mode: optional Stage 1 reference extraction -> Stage 2 configurable restoration loop (nullable targets, unlimited rounds/budget/stale-stop) -> optional Stage 3 benchmark & audit
 * - `style.pitch`       (lock `style:<id>/pitch/<slot>`) — 16:9 gameplay mockup & promotional key visual pitch sheets
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, STYLE_STEPS } from '../../../shared/pipelines.js'
import {
  DEFAULT_ITERATION_SUBJECTS,
  STYLE_ASSET_CATEGORIES,
  STYLE_BENCHMARK_META_BY_SLOT,
  STYLE_CATEGORY_BY_ID,
} from '../../../shared/styleTagPresets.js'
import {
  estimateImageUnitUsd,
  type GeminiImageSize,
  ModelSettings,
  StyleArtRoute,
  StyleAssetCategory,
  StyleAutoLoopConfig,
  StyleAutoLoopStopReason,
  StyleAutoLoopSummary,
  StyleBenchmarkCsdScore,
  StyleBenchmarkMode,
  StyleBenchmarkSlot,
  StyleCsdScoreStatus,
  StyleDirectionProposal,
  StyleExploreRound,
  StyleExploreVariant,
  StyleIterationRound,
  StyleIterationSample,
  StylePack,
  StylePackRefInfo,
  StylePitchSlot,
  StylePortraitRoute,
  StyleReferenceCategory,
} from '../../../shared/types.js'
import {
  estimateMultimodalTextCostUsd,
  getNb3ThinkingLevel,
  getTextThinkingLevel,
  resolveModelSettings,
} from '../../config.js'
import {
  benchmarkSlotSchema,
  idSchema,
  modelSettingsOverrideSchema,
  styleAssetCategorySchema,
  styleAutoLoopConfigSchema,
  stylePitchSlotSchema,
  styleReferenceCategorySchema,
  uploadIdSchema,
} from '../../schemas/common.js'
import { formatGeminiError, toDataUrl } from '../../services/geminiClient.js'
import {
  applyExploreTagChangesPreservingLocked,
  auditStyleBenchmarks,
  brainstormStyleDirections,
  evaluateIterationRound,
  extractStyleFromReferences,
  generateIterationSampleImage,
  generateSingleBenchmarkImage,
  generateStylePitchImage,
  MAX_STYLE_EXTRACT_REFERENCES,
  mergeExtractedTagsPreservingLocked,
  proposeExploreVariants,
  refineStyleTagsWithInstruction,
} from '../../services/styleDirector.js'
import { isCsdScoringEnabled, scoreImageAgainstReferences } from '../../services/styleSimilarity.js'
import {
  decodeDataUrl as dataUrlToBuffer,
  hasUnsafeRawId,
  sanitizeId,
  type UploadStorageOptions,
} from '../../storage/fsUtils.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
} from '../../storage/gameProjectStore.js'
import {
  assertStylePackEditable,
  defaultStyleStore,
  isStyleBenchmarkSlot,
  STYLE_BENCHMARK_LABELS_ZH,
  STYLE_BENCHMARK_SLOTS,
  STYLE_PITCH_LABELS_ZH,
  styleExploreSlot,
  styleIterationSlot,
  type StylePackStore,
} from '../../storage/stylePackStore.js'
import { billingStore } from '../../storage/billingStore.js'
import { isAbortError } from '../jobContext.js'
import { defineJobKind, jobEngine, type JobEngine } from '../jobEngine.js'
import {
  assertUploadExists,
  readUploadFileDetails as readStyleUploadBuffer,
} from '../jobHelpers.js'

const stylePackIdSchema = idSchema('风格包 ID')

export interface StyleJobServices {
  extractStyleFromReferences: typeof extractStyleFromReferences
  refineStyleTagsWithInstruction: typeof refineStyleTagsWithInstruction
  brainstormStyleDirections: typeof brainstormStyleDirections
  proposeExploreVariants: typeof proposeExploreVariants
  generateIterationSampleImage: typeof generateIterationSampleImage
  evaluateIterationRound: typeof evaluateIterationRound
  generateSingleBenchmarkImage: typeof generateSingleBenchmarkImage
  auditStyleBenchmarks: typeof auditStyleBenchmarks
  generateStylePitchImage: typeof generateStylePitchImage
  scoreImageAgainstReferences: typeof scoreImageAgainstReferences
  isCsdScoringEnabled: typeof isCsdScoringEnabled
}

export interface StylePitchCharacterRef {
  id: string
  name: string
  role: 'master' | 'portrait'
  dataUrl: string
}

export interface StyleJobsDeps {
  styleStore?: StylePackStore
  findGamesReferencingStylePack?: (stylePackId: string) => StylePackRefInfo[]
  readCharacterMasterDataUrl?: (gameId: string, characterId: string) => string | null
  readCharacterPitchRef?: (
    gameId: string,
    characterId: string,
    preferPortrait: boolean
  ) => StylePitchCharacterRef | null
  uploadOptions?: UploadStorageOptions
  services?: Partial<StyleJobServices>
}

const DEFAULT_STYLE_JOB_SERVICES: StyleJobServices = {
  extractStyleFromReferences,
  refineStyleTagsWithInstruction,
  brainstormStyleDirections,
  proposeExploreVariants,
  generateIterationSampleImage,
  evaluateIterationRound,
  generateSingleBenchmarkImage,
  auditStyleBenchmarks,
  generateStylePitchImage,
  scoreImageAgainstReferences,
  isCsdScoringEnabled,
}

function defaultReadCharacterMasterDataUrl(gameId: string, characterId: string): string | null {
  if (!loadGameProject(gameId)) return null
  const master = getGameScopedStores(gameId).characters.resolveActiveFile(characterId, 'master')
  if (!master || !fs.existsSync(master.absPath)) return null
  const buf = fs.readFileSync(master.absPath)
  return toDataUrl(buf.toString('base64'), master.mimeType || 'image/png')
}

function defaultReadCharacterPitchRef(
  gameId: string,
  characterId: string,
  preferPortrait: boolean
): StylePitchCharacterRef | null {
  if (!loadGameProject(gameId)) return null
  const charStore = getGameScopedStores(gameId).characters
  const view = charStore.getView(characterId)
  if (!view) return null

  const readPortrait = (): StylePitchCharacterRef | null => {
    const preferred =
      view.portraits?.find((p) => p.kind === 'full_body') ||
      view.portraits?.find((p) => p.kind === 'bust') ||
      view.portraits?.[0]
    if (!preferred) return null
    const resolved = charStore.resolveActiveFile(characterId, `portrait:${preferred.id}`)
    if (!resolved || !fs.existsSync(resolved.absPath)) return null
    const buf = fs.readFileSync(resolved.absPath)
    return {
      id: view.id,
      name: view.name,
      role: 'portrait',
      dataUrl: toDataUrl(buf.toString('base64'), resolved.mimeType || 'image/png'),
    }
  }

  const readMaster = (): StylePitchCharacterRef | null => {
    const master = charStore.resolveActiveFile(characterId, 'master')
    if (!master || !fs.existsSync(master.absPath)) return null
    const buf = fs.readFileSync(master.absPath)
    return {
      id: view.id,
      name: view.name,
      role: 'master',
      dataUrl: toDataUrl(buf.toString('base64'), master.mimeType || 'image/png'),
    }
  }

  return preferPortrait ? readPortrait() || readMaster() : readMaster() || readPortrait()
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

/**
 * Stable subject identity key so CSD deltas compare the EXACT same fixed test subject
 * across rounds (never cross-comparing Subject A against Subject B within the same category).
 */
export function buildIterationSubjectKey(sample: {
  key: string
  category: StyleAssetCategory
  subjectPrompt: string
}): string {
  return `${sample.category}::${sample.key}::${sample.subjectPrompt.replace(/\s+/g, ' ').trim().toLowerCase()}`
}

/**
 * Run async workers in parallel with fail-fast sibling cancellation and full settlement wait.
 * Unlike raw `Promise.all`, on the first rejection it immediately aborts all sibling workers via
 * a linked `AbortController` and waits for `Promise.allSettled` before rethrowing, guaranteeing
 * zero detached writes after lock release and full billing settlement before summary persistence.
 */
async function runParallelFailFast<T, R>(
  items: readonly T[],
  parentSignal: AbortSignal,
  worker: (item: T, signal: AbortSignal) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const controller = new AbortController()
  const onParentAbort = () => controller.abort(parentSignal.reason)
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason)
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }

  let firstError: unknown = null
  let hasError = false
  try {
    const settled = await Promise.allSettled(
      items.map(async (item) => {
        try {
          return await worker(item, controller.signal)
        } catch (err) {
          if (!hasError || (isAbortError(firstError) && !isAbortError(err))) {
            hasError = true
            firstError = err
          }
          if (!controller.signal.aborted) {
            controller.abort(err)
          }
          throw err
        }
      })
    )
    if (hasError) {
      throw firstError
    }
    const results: R[] = []
    for (const entry of settled) {
      if (entry.status === 'fulfilled') {
        results.push(entry.value)
      } else {
        throw entry.reason
      }
    }
    return results
  } finally {
    parentSignal.removeEventListener('abort', onParentAbort)
  }
}

function estimateExtractCostUsd(params: { referenceCount: number; model?: string }): number {
  return estimateMultimodalTextCostUsd({
    imageCount: Math.max(1, Math.min(MAX_STYLE_EXTRACT_REFERENCES, params.referenceCount)),
    promptChars: 3500,
    expectedOutputTokens: 1600,
    model: params.model,
    thinkingLevel: getTextThinkingLevel('style_extract', params.model),
  })
}

function estimateIterationRoundCostUsd(params: {
  sampleCount: number
  referenceCount: number
  imageSize: GeminiImageSize
  model?: string
}): number {
  const imagesUsd =
    params.sampleCount *
    estimateImageUnitUsd(params.imageSize, {
      thinkingLevel: getNb3ThinkingLevel('style_iterate'),
    })
  const evalUsd = estimateMultimodalTextCostUsd({
    imageCount: Math.min(8, Math.max(0, params.referenceCount)) + params.sampleCount,
    promptChars: 4500,
    expectedOutputTokens: 1600,
    model: params.model,
    thinkingLevel: getTextThinkingLevel('style_evaluate', params.model),
  })
  return Number((imagesUsd + evalUsd).toFixed(4))
}

function estimateBenchmarkCostUsd(params: {
  slotCount: number
  auditImageCount?: number
  imageSize: GeminiImageSize
  model?: string
}): number {
  const imagesUsd =
    params.slotCount *
    estimateImageUnitUsd(params.imageSize, {
      thinkingLevel: getNb3ThinkingLevel('style_benchmark'),
    })
  const auditUsd = estimateMultimodalTextCostUsd({
    imageCount: params.auditImageCount ?? params.slotCount,
    promptChars: 3500,
    expectedOutputTokens: 1400,
    model: params.model,
    thinkingLevel: getTextThinkingLevel('style_benchmark_audit', params.model),
  })
  return Number((imagesUsd + auditUsd).toFixed(4))
}

function resolveAutoIterationCategories(
  explicitCategories: readonly StyleAssetCategory[],
  references: readonly { category: StyleReferenceCategory }[]
): StyleAssetCategory[] {
  const uniqueExplicit = Array.from(new Set(explicitCategories))
  if (uniqueExplicit.length > 0) return uniqueExplicit
  const present = new Set<StyleAssetCategory>()
  for (const r of references) {
    if (r.category !== 'auto') present.add(r.category)
  }
  const ordered = STYLE_ASSET_CATEGORIES.map((c) => c.id).filter((id) => present.has(id))
  return ordered.length > 0 ? ordered : ['character']
}

// ============================================================================
// Input Schemas (exported for reuse in `trpc/routers/styles.ts`)
// ============================================================================

export const styleExtractInputSchema = z.object({
  stylePackId: stylePackIdSchema.optional(),
  name: z.string().trim().max(120).optional(),
  uploadIds: z.array(uploadIdSchema).max(MAX_STYLE_EXTRACT_REFERENCES).optional(),
  uploadCategories: z
    .record(z.string().max(128), styleReferenceCategorySchema)
    .refine((r) => Object.keys(r).length <= MAX_STYLE_EXTRACT_REFERENCES, '参考图品类映射数量超限。')
    .optional(),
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
  customSubjects: z
    .record(z.string().max(64), z.string().max(1000))
    .refine((r) => Object.keys(r).length <= 12, '自定义测试题数量超限。')
    .optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

export const styleBenchmarkInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  mode: z.enum(['character_pair', 'full_7_panel']).optional(),
  slots: z.array(benchmarkSlotSchema).min(1).max(7).optional(),
  customPrompts: z
    .record(z.string().max(64), z.string().max(1000))
    .refine((r) => Object.keys(r).length <= 7, '自定义试样提示词数量超限。')
    .optional(),
  reuseExistingNeutral: z.boolean().optional(),
  skipAudit: z.boolean().optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

export const styleBrainstormInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  prompt: z.string().trim().min(1, '请输入一句话游戏描述。').max(1000),
  artRoute: z.enum(['hd_2d', 'pixel']).optional(),
  portraitRoute: z.enum(['match_game', 'hd_illustration']).optional(),
  previewCategory: styleAssetCategorySchema.optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

export const styleExploreInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  category: styleAssetCategorySchema,
  subjectPrompt: z.string().trim().max(1000).optional(),
  instruction: z.string().trim().max(1000).optional(),
  count: z.number().int().min(2).max(4).optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

export const styleAutoIterateInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  config: styleAutoLoopConfigSchema,
  /** Optional Stage 1 extraction inputs used when `config.autoExtractFirst` is true */
  referenceIds: z.array(z.string().trim().min(1).max(64)).max(MAX_STYLE_EXTRACT_REFERENCES).optional(),
  sourceGameId: z.string().trim().min(1).max(64).optional(),
  sourceCharacterId: z.string().trim().min(1).max(64).optional(),
  extractNote: z.string().max(1000).optional(),
  preferredArtRoute: z.enum(['hd_2d', 'pixel']).optional(),
  customSubjects: z
    .record(z.string().max(64), z.string().max(1000))
    .refine((r) => Object.keys(r).length <= 12, '自定义测试题数量超限。')
    .optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

export const stylePitchInputSchema = z.object({
  stylePackId: stylePackIdSchema,
  slot: stylePitchSlotSchema,
  gameId: z.string().trim().min(1).max(64).nullable().optional(),
  characterIds: z.array(z.string().trim().min(1).max(64)).max(4).optional(),
  customPrompt: z.string().trim().max(1200).optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  models: modelSettingsOverrideSchema,
})

interface PlannedIterationSample {
  key: string
  category: StyleAssetCategory
  labelZh: string
  subjectPrompt: string
}

function buildPlannedIterationSamples(
  categories: readonly StyleAssetCategory[],
  customSubjects?: Record<string, string>
): PlannedIterationSample[] {
  const uniqueCats = Array.from(new Set(categories))
  const out: PlannedIterationSample[] = []
  if (uniqueCats.length === 1) {
    const cat = uniqueCats[0]
    const [subjA, subjB] = DEFAULT_ITERATION_SUBJECTS[cat]
    out.push(
      {
        key: subjA.key,
        category: cat,
        labelZh: subjA.labelZh,
        subjectPrompt: customSubjects?.[subjA.key]?.trim() || subjA.promptEn,
      },
      {
        key: subjB.key,
        category: cat,
        labelZh: subjB.labelZh,
        subjectPrompt: customSubjects?.[subjB.key]?.trim() || subjB.promptEn,
      }
    )
  } else {
    for (const cat of uniqueCats) {
      const [subjA] = DEFAULT_ITERATION_SUBJECTS[cat]
      out.push({
        key: subjA.key,
        category: cat,
        labelZh: subjA.labelZh,
        subjectPrompt: customSubjects?.[subjA.key]?.trim() || subjA.promptEn,
      })
    }
  }
  return out
}

// ============================================================================
// Factory for All 8 Style Lab Job Kinds
// ============================================================================

export function createStyleJobKinds(deps: StyleJobsDeps = {}) {
  const styleStore = deps.styleStore ?? defaultStyleStore
  const findReferencingGames = deps.findGamesReferencingStylePack ?? findGamesReferencingStylePack
  const readCharacterMaster = deps.readCharacterMasterDataUrl ?? defaultReadCharacterMasterDataUrl
  const readCharacterPitchRef = deps.readCharacterPitchRef ?? defaultReadCharacterPitchRef
  const uploadOptions = deps.uploadOptions
  const svc: StyleJobServices = { ...DEFAULT_STYLE_JOB_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. style.extract (<= 10 references, auto category guess, incremental locked-tag preservation)
  // --------------------------------------------------------------------------
  type StyleExtractPrepared = z.infer<typeof styleExtractInputSchema>

  /**
   * Shared reference extraction helper reused by both `style.extract` and `style.autoIterate` (Stage 1).
   * Preserves locked tags & chassis lock and writes back AI-guessed categories for `'auto'` references.
   */
  async function executeExtractIntoStylePack(params: {
    scope: JobScope
    stylePackId?: string
    name?: string
    uploadIds?: readonly string[]
    uploadCategories?: Record<string, StyleReferenceCategory>
    referenceIds?: readonly string[]
    sourceGameId?: string
    sourceCharacterId?: string
    note?: string
    incremental?: boolean
    preferredArtRoute?: StyleArtRoute
    /** When true, persist a character-master source into the style pack's references (`category: 'character'`) for Stage 2 evaluation & CSD */
    persistCharacterRef?: boolean
    settings: ModelSettings
    signal: AbortSignal
    callLabel: string
    isCancelled: () => boolean
  }): Promise<{ targetPackId: string; tagCount: number; refCount: number } | null> {
    const existingView = params.stylePackId
      ? styleStore.getView(params.stylePackId, findReferencingGames)
      : null
    if (params.stylePackId && !existingView) {
      throw new Error(`风格包 "${params.stylePackId}" 不存在。`)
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

    for (let idx = 0; idx < (params.uploadIds || []).length; idx++) {
      if (refEntries.length >= MAX_STYLE_EXTRACT_REFERENCES) break
      const uid = params.uploadIds![idx]
      const loaded = readStyleUploadBuffer(params.scope, uid, uploadOptions)
      const refId = sanitizeId(path.basename(uid, loaded.extension), 'ref', 48)
      const userCat = params.uploadCategories?.[uid] ?? 'auto'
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

    if (params.stylePackId) {
      for (const refId of params.referenceIds || []) {
        if (refEntries.length >= MAX_STYLE_EXTRACT_REFERENCES) break
        const dataUrl = styleStore.readReferenceDataUrl(params.stylePackId, refId)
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

    if (refEntries.length === 0 && params.sourceGameId && params.sourceCharacterId) {
      const charMaster = readCharacterMaster(params.sourceGameId, params.sourceCharacterId)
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
      : params.preferredArtRoute

    const hasLockedTags = Boolean(existingView?.tags.some((t) => t.locked))
    const isIncremental = Boolean(params.incremental || hasLockedTags)

    const extracted = await svc.extractStyleFromReferences({
      references: refEntries.map((r) => ({
        dataUrl: r.dataUrl,
        category: r.category,
        label: r.label,
      })),
      note: params.note,
      preferredArtRoute: effectivePreferredRoute,
      existingTags: existingView?.tags,
      existingExcludedContentTags: existingView?.excludedContentTags,
      incremental: isIncremental,
      settings: params.settings,
      signal: params.signal,
      callLabel: params.callLabel,
    })
    if (params.isCancelled() || params.signal.aborted) return null

    const guessedCatByIdx = new Map<number, StyleAssetCategory>(
      extracted.referenceCategories.map((rc) => [rc.refIndex, rc.category])
    )

    let targetPackId: string
    let tagCount: number
    if (existingView) {
      // Re-read fresh pack state right before saving so tags locked by the user mid-flight are never lost
      const latestPack =
        styleStore.loadStylePack(existingView.id, findReferencingGames) ?? existingView
      const safeTags = mergeExtractedTagsPreservingLocked(
        latestPack.tags,
        extracted.tags,
        isIncremental,
        extracted.removedTagIds
      )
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
          ...(params.name?.trim() ? { name: params.name.trim() } : {}),
          techSpecs: safeTechSpecs,
          tags: safeTags,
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
      tagCount = safeTags.length
    } else {
      const created = styleStore.createStylePack({
        name: params.name?.trim() || extracted.suggestedName,
        status: 'draft',
        techSpecs: extracted.techSpecs,
        tags: extracted.tags,
        excludedContentTags: extracted.excludedContentTags,
        sourceSummary: `AI 从 ${refEntries.length} 张参考图反推风格标签`,
      })
      targetPackId = created.id
      tagCount = extracted.tags.length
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
      } else if (entry.source === 'character' && params.persistCharacterRef) {
        const gameScopeKey = `${params.sourceGameId || 'game'}::${params.sourceCharacterId || 'master'}`
        const scopeHash = crypto.createHash('sha1').update(gameScopeKey).digest('hex').slice(0, 8)
        const charSlug = sanitizeId(params.sourceCharacterId || 'master', 'master', 30)
        const charRefId = sanitizeId(`char_${scopeHash}_${charSlug}`, 'ref', 48)
        const charBuffer = dataUrlToBuffer(entry.dataUrl)
        const existingDataUrl = existingRefIds.has(charRefId)
          ? styleStore.readReferenceDataUrl(targetPackId, charRefId)
          : null
        const existingBuffer = existingDataUrl ? dataUrlToBuffer(existingDataUrl) : null
        const needsWrite = !existingBuffer || !existingBuffer.equals(charBuffer)
        if (needsWrite) {
          const mimeMatch = entry.dataUrl.match(/^data:([^;]+);base64,/i)
          const mimeType = mimeMatch?.[1] || 'image/png'
          const extension =
            mimeType.includes('jpeg') || mimeType.includes('jpg')
              ? '.jpg'
              : mimeType.includes('webp')
                ? '.webp'
                : '.png'
          styleStore.addReferenceImage(
            targetPackId,
            {
              refId: charRefId,
              buffer: charBuffer,
              mimeType,
              extension,
              label: entry.label || '角色定妆参考',
              category: 'character',
            },
            findReferencingGames
          )
          existingRefIds.add(charRefId)
        } else {
          categoryUpdates[charRefId] = 'character'
        }
      }
    }

    if (Object.keys(categoryUpdates).length > 0) {
      styleStore.updateReferenceCategoriesBatch(
        targetPackId,
        categoryUpdates,
        findReferencingGames
      )
    }

    return { targetPackId, tagCount, refCount: refEntries.length }
  }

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
        assertStylePackEditable(view, '反推风格标签')
        assertStepReady(STYLE_STEPS, view.progress, 'start')
        existingName = view.name
        existingId = view.id
      }

      if (input.sourceGameId && hasUnsafeRawId(input.sourceGameId)) {
        throw new Error('非法来源游戏项目 ID。')
      }
      if (input.sourceCharacterId && hasUnsafeRawId(input.sourceCharacterId)) {
        throw new Error('非法来源角色 ID。')
      }

      const uploadIds = Array.from(new Set(input.uploadIds || [])).slice(
        0,
        MAX_STYLE_EXTRACT_REFERENCES
      )
      const referenceIds = Array.from(new Set(input.referenceIds || [])).slice(
        0,
        MAX_STYLE_EXTRACT_REFERENCES
      )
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
        const outcome = await executeExtractIntoStylePack({
          scope: helpers.scope,
          stylePackId: input.stylePackId,
          name: input.name,
          uploadIds: input.uploadIds,
          uploadCategories: input.uploadCategories,
          referenceIds: input.referenceIds,
          sourceGameId: input.sourceGameId,
          sourceCharacterId: input.sourceCharacterId,
          note: input.note,
          incremental: input.incremental,
          preferredArtRoute: input.preferredArtRoute,
          settings,
          signal: itemCtx.signal,
          callLabel: 'style-extract',
          isCancelled: helpers.isCancelled,
        })
        if (outcome) {
          itemCtx.setVersionId(outcome.targetPackId)
        }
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
      assertStylePackEditable(view, 'AI 微调风格标签')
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
        if (helpers.isCancelled()) return

        // Re-read latest tags from disk so any tag locked while Gemini was running stays protected
        const latestPack = styleStore.loadStylePack(pack.id, findReferencingGames) ?? pack
        const lockedNow = latestPack.tags.filter((t) => t.locked)
        const lockedIdsNow = new Set(lockedNow.map((t) => t.id))
        const safeRefinedTags = [
          ...lockedNow.map((t) => ({ ...t, ...(t.categories ? { categories: [...t.categories] } : {}) })),
          ...refined.tags.filter((t) => !lockedIdsNow.has(t.id)),
        ]

        styleStore.updateStylePack(
          pack.id,
          {
            tags: safeRefinedTags,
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
  interface StyleIteratePrepared {
    stylePackId: string
    roundId: string
    roundNumber: number
    categories: StyleAssetCategory[]
    plannedSamples: PlannedIterationSample[]
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  interface GeneratedIterationSample {
    plan: PlannedIterationSample
    imageDataUrl: string
    pngBuffer: Buffer
    versionId: string
    slot: string
    imageUrl: string
    interactionId?: string
    /** True when recovered from `vStore` or `$0`-resumed from an already-billed prior attempt. */
    priorBilledInteractionId?: string
  }

  /**
   * Shared single-sample generation helper used by both `style.iterate` and `style.autoIterate`.
   * Real token billing is recorded automatically by `geminiClient` (deduped by `interactionId`).
   */
  async function generateAndPersistIterationSample(params: {
    pack: StylePack
    roundId: string
    plan: PlannedIterationSample
    imageSize: GeminiImageSize
    callLabel: string
    jobId: string
    itemCtx: {
      signal: AbortSignal
      getRecordedInteraction?: (callLabel: string) => string | undefined
      setVersionId?: (versionId: string) => void
    }
    isCancelled: () => boolean
  }): Promise<GeneratedIterationSample | null> {
    const { pack, roundId, plan, imageSize, callLabel, jobId, itemCtx, isCancelled } = params
    const prevRecordedId = itemCtx.getRecordedInteraction?.(callLabel)
    const wasPreBilled = Boolean(prevRecordedId && billingStore.hasInteraction(prevRecordedId))
    const res = await svc.generateIterationSampleImage({
      pack,
      category: plan.category,
      subjectPrompt: plan.subjectPrompt,
      imageSize,
      signal: itemCtx.signal,
      callLabel,
    })
    if (isCancelled() || itemCtx.signal.aborted) {
      return null
    }
    const pngBuffer = dataUrlToBuffer(res.imageDataUrl)
    const saved = styleStore.saveIterationSampleImage(pack.id, {
      roundId,
      sampleKey: plan.key,
      category: plan.category,
      labelZh: plan.labelZh,
      subjectPrompt: plan.subjectPrompt,
      pngBuffer,
      jobId,
      interactionId: res.interactionId || undefined,
    })
    itemCtx.setVersionId?.(saved.version.id)
    const priorBilledInteractionId =
      wasPreBilled && res.interactionId && res.interactionId === prevRecordedId
        ? res.interactionId
        : undefined
    return {
      plan,
      imageDataUrl: res.imageDataUrl,
      pngBuffer,
      versionId: saved.version.id,
      slot: saved.slot,
      imageUrl: saved.imageUrl,
      ...(res.interactionId ? { interactionId: res.interactionId } : {}),
      ...(priorBilledInteractionId ? { priorBilledInteractionId } : {}),
    }
  }

  /**
   * Shared Wave-2 evaluation, subject-matched CSD scoring, and round persistence helper
   * used by both `style.iterate` and `style.autoIterate` (eliminating duplicate round logic
   * and keeping per-subject / round-average CSD deltas strictly consistent).
   */
  async function evaluateScoreAndPersistIterationRound(params: {
    pack: StylePack
    roundId: string
    roundNumber: number
    categories: StyleAssetCategory[]
    generatedList: readonly GeneratedIterationSample[]
    settings: ModelSettings
    callLabel: string
    roundStartJobCostUsd: number
    getJobCostUsd: () => number
    itemCtx: {
      signal: AbortSignal
    }
    isCancelled: () => boolean
  }): Promise<{
    round: StyleIterationRound
    csdAvgScore: number | null
    csdStatus: StyleCsdScoreStatus
    firstCsdError: string | null
  } | null> {
    const {
      pack,
      roundId,
      roundNumber,
      categories,
      generatedList,
      settings,
      callLabel,
      roundStartJobCostUsd,
      getJobCostUsd,
      itemCtx,
      isCancelled,
    } = params

    const allRefs = styleStore.readReferenceBuffers(pack.id)
    const previousRounds = pack.iterations || []

    const evalRes = await svc.evaluateIterationRound({
      pack,
      categories,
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
      callLabel,
    })
    if (isCancelled() || itemCtx.signal.aborted) return null

    // Track last scored CSD strictly per fixed test subject (`category + key + subjectPrompt`)
    const lastCsdBySubject = new Map<string, number>()
    for (const prev of previousRounds) {
      for (const s of prev.samples) {
        if (typeof s.csdScore === 'number') {
          lastCsdBySubject.set(buildIterationSubjectKey(s), s.csdScore)
        }
      }
    }

    const samples: StyleIterationSample[] = []
    const scoredValues: number[] = []
    const matchedPrevScores: number[] = []
    let firstCsdError: string | null = null
    let sawDisabled = false
    let sawNoRefs = false

    for (const g of generatedList) {
      if (isCancelled() || itemCtx.signal.aborted) return null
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
      if (isCancelled() || itemCtx.signal.aborted) return null

      let delta: number | null = null
      if (csdRes.status === 'scored' && typeof csdRes.score === 'number') {
        scoredValues.push(csdRes.score)
        const prevSubjScore = lastCsdBySubject.get(buildIterationSubjectKey(g.plan))
        if (typeof prevSubjScore === 'number') {
          delta = csdRes.score - prevSubjScore
          matchedPrevScores.push(prevSubjScore)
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

    if (isCancelled() || itemCtx.signal.aborted) return null

    const csdAvgScore =
      scoredValues.length > 0
        ? Math.round(scoredValues.reduce((a, b) => a + b, 0) / scoredValues.length)
        : null

    // Compute round-level CSD delta ONLY when every scored sample in this round has a matched
    // same-subject prior baseline, ensuring apples-to-apples comparison across identical subjects.
    const csdDelta =
      csdAvgScore !== null && matchedPrevScores.length === scoredValues.length
        ? csdAvgScore -
          Math.round(matchedPrevScores.reduce((a, b) => a + b, 0) / matchedPrevScores.length)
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

    const priorSampleIds = generatedList
      .map((g) => g.priorBilledInteractionId)
      .filter((id): id is string => Boolean(id))
    const priorBilledSampleCost =
      priorSampleIds.length > 0 ? billingStore.sumByInteractionIds(priorSampleIds) : 0
    const roundCost = Math.max(0, getJobCostUsd() - roundStartJobCostUsd) + priorBilledSampleCost

    const round: StyleIterationRound = {
      id: roundId,
      roundNumber,
      createdAt: new Date().toISOString(),
      categories,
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

    if (isCancelled() || itemCtx.signal.aborted) return null
    styleStore.appendIterationRound(pack.id, round, findReferencingGames)
    return {
      round,
      csdAvgScore,
      csdStatus,
      firstCsdError,
    }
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
      assertStylePackEditable(view, '运行还原打磨')
      assertStepReady(STYLE_STEPS, view.progress, 'iterate')

      const categories = Array.from(new Set(input.categories))
      if (categories.length === 0) {
        throw new Error('请至少选择一个要打磨的品类。')
      }

      const plannedSamples = buildPlannedIterationSamples(categories, input.customSubjects)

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
      const roundStartJobCostUsd = helpers.job.costUsd

      const generatedByKey = new Map<string, GeneratedIterationSample>()

      // Wave 1: Generate tag-only restoration samples in parallel
      await Promise.all(
        input.plannedSamples.map(async (plan) => {
          if (!helpers.getItem(plan.key)) return
          await helpers.runItem(plan.key, async (itemCtx) => {
            itemCtx.setProgress(`正在仅用标签生成 ${plan.labelZh}…`)
            const sample = await generateAndPersistIterationSample({
              pack,
              roundId: input.roundId,
              plan,
              imageSize: input.imageSize,
              callLabel: `iterate-${plan.key}`,
              jobId: helpers.job.id,
              itemCtx,
              isCancelled: helpers.isCancelled,
            })
            if (sample) {
              generatedByKey.set(plan.key, sample)
            }
          })
        })
      )

      if (helpers.isCancelled()) return

      // Recover any Wave 1 samples already persisted in a prior attempt before partial retry
      const vStore = styleStore.getVersionStore(pack.id)
      for (const plan of input.plannedSamples) {
        if (generatedByKey.has(plan.key)) continue
        const slot = styleIterationSlot(input.roundId, plan.key)
        const existingEntry = vStore?.active(slot)
        const rel = existingEntry?.files.image
        if (!existingEntry || !rel) continue
        const resolved = styleStore.resolveAssetFile(pack.id, existingEntry.id, rel)
        if (!resolved || !fs.existsSync(resolved.absPath)) continue
        const pngBuffer = fs.readFileSync(resolved.absPath)
        const priorIntId = existingEntry.meta?.interactionId
        generatedByKey.set(plan.key, {
          plan,
          imageDataUrl: toDataUrl(pngBuffer.toString('base64'), resolved.mimeType || 'image/png'),
          pngBuffer,
          versionId: existingEntry.id,
          slot,
          imageUrl: `/api/assets/style/${encodeURIComponent(pack.id)}/v/${encodeURIComponent(existingEntry.id)}/${rel}?scope=styles`,
          ...(priorIntId ? { interactionId: priorIntId, priorBilledInteractionId: priorIntId } : {}),
        })
      }

      const generatedList = input.plannedSamples
        .map((p) => generatedByKey.get(p.key))
        .filter((x): x is GeneratedIterationSample => Boolean(x))

      if (generatedList.length === 0) {
        throw new Error('本轮没有成功生成任何候选图，请检查网络或配额后重试。')
      }

      // Wave 2: Gemini 8-dimension evaluation + CSD same-subject scoring
      await helpers.runItem('evaluate', async (itemCtx) => {
        itemCtx.setProgress('正在对比参考图进行 8 维度打分并计算 CSD 相似度…')
        await evaluateScoreAndPersistIterationRound({
          pack,
          roundId: input.roundId,
          roundNumber: input.roundNumber,
          categories: input.categories,
          generatedList,
          settings,
          callLabel: 'iterate-eval',
          roundStartJobCostUsd,
          getJobCostUsd: () => helpers.job.costUsd,
          itemCtx,
          isCancelled: helpers.isCancelled,
        })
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

  /**
   * Shared benchmark suite runner (Wave 1 `neutral_char` -> Wave 2 parallel rest -> Wave 3 Vision + CSD Audit)
   * reused by both `style.benchmark` and `style.autoIterate` (Stage 3).
   */
  async function executeBenchmarkSuite(params: {
    pack: StylePack
    slots: readonly StyleBenchmarkSlot[]
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
    skipAudit?: boolean
    imageSize: GeminiImageSize
    settings: ModelSettings
    jobId: string
    signal: AbortSignal
    isCancelled: () => boolean
    hasSkippedQuotaItems?: () => boolean
    /** When true, Wave 2 aborts siblings on first rejection and waits for full settlement before throwing */
    failFast?: boolean
    /** When true, Wave 3 audit still runs when all requested slots were already persisted on disk */
    allowAuditWithDiskOnly?: boolean
    onAuditProgress: (msg: string) => void
    runSlot: (
      slot: StyleBenchmarkSlot,
      fn: (slotCtx: {
        signal: AbortSignal
        setProgress: (msg: string) => void
        setVersionId?: (versionId: string) => void
        getRecordedInteraction?: (callLabel: string) => string | undefined
      }) => Promise<void>,
      overrideSignal?: AbortSignal
    ) => Promise<void>
    onSlotCompleted?: (slot: StyleBenchmarkSlot) => void
    buildCallLabel?: (slot: StyleBenchmarkSlot) => string
    onRecoveredBilledInteraction?: (interactionId: string) => void
  }): Promise<{ completedSlots: StyleBenchmarkSlot[] }> {
    const { pack, slots, customPrompts, skipAudit, imageSize, settings, jobId } = params
    const allRefs = styleStore.readReferenceBuffers(pack.id)

    let neutralAnchorUrl = styleStore.readStyleAnchorDataUrl(pack.id, 'neutral_char')
    const wave1 = slots.filter((slot) => slot === 'neutral_char')
    const wave2 = slots.filter((slot) => slot !== 'neutral_char')

    const succeededSamples: Array<{
      slot: StyleBenchmarkSlot
      labelZh: string
      imageDataUrl: string
      pngBuffer: Buffer
    }> = []

    const executeOneSlot = async (
      slot: StyleBenchmarkSlot,
      opts: { allowNeutralAnchor: boolean; signal: AbortSignal }
    ): Promise<void> => {
      await params.runSlot(
        slot,
        async (slotCtx) => {
          const meta = STYLE_BENCHMARK_META_BY_SLOT[slot]
          const labelZh = meta.labelZh
          const prompt = customPrompts?.[slot]?.trim() || meta.defaultPromptEn
          slotCtx.setProgress(`正在生成${labelZh}…`)

          // Select up to 3 same-category uploaded references (except contrast_char, which uses neutral anchor to test anti-copy)
          const sameCatRefs =
            slot === 'contrast_char'
              ? []
              : allRefs
                  .filter((r) => r.category === meta.category)
                  .slice(0, 3)
                  .map((r) => r.dataUrl)

          const isHdPortraitDualRoute =
            slot === 'portrait' &&
            pack.techSpecs.artRoute === 'pixel' &&
            pack.techSpecs.portraitRoute === 'hd_illustration'
          const callLabel = params.buildCallLabel ? params.buildCallLabel(slot) : 'benchmark-image'
          const prevRecordedId = slotCtx.getRecordedInteraction?.(callLabel)
          const wasPreBilled = Boolean(prevRecordedId && billingStore.hasInteraction(prevRecordedId))

          const res = await svc.generateSingleBenchmarkImage({
            pack,
            slot,
            subjectPrompt: prompt,
            imageSize,
            categoryRefDataUrls: sameCatRefs,
            styleAnchorDataUrl:
              opts.allowNeutralAnchor && !isHdPortraitDualRoute ? neutralAnchorUrl : null,
            signal: slotCtx.signal,
            callLabel,
          })

          if (wasPreBilled && res.interactionId && res.interactionId === prevRecordedId) {
            params.onRecoveredBilledInteraction?.(res.interactionId)
          }
          if (params.isCancelled() || slotCtx.signal.aborted) return

          const pngBuffer = dataUrlToBuffer(res.imageDataUrl)
          const saved = styleStore.saveBenchmarkVersion(
            pack.id,
            {
              slot,
              pngBuffer,
              labelZh,
              prompt,
              jobId,
              interactionId: res.interactionId || undefined,
            },
            findReferencingGames
          )
          slotCtx.setVersionId?.(saved.version.id)
          if (slot === 'neutral_char') {
            neutralAnchorUrl = res.imageDataUrl
          }
          succeededSamples.push({ slot, labelZh, imageDataUrl: res.imageDataUrl, pngBuffer })
          params.onSlotCompleted?.(slot)
        },
        opts.signal
      )
    }

    // Wave 1: Mint `neutral_char` first so Wave 2 slots can fall back to it when a category has no uploaded refs
    for (const slot of wave1) {
      if (params.isCancelled() || params.signal.aborted) break
      await executeOneSlot(slot, { allowNeutralAnchor: false, signal: params.signal })
    }

    // Wave 2: Generate remaining slots in parallel (image lane concurrency throttled by scheduler)
    if (wave2.length > 0 && !params.isCancelled() && !params.signal.aborted) {
      if (params.failFast) {
        await runParallelFailFast(wave2, params.signal, (slot, linkedSignal) =>
          executeOneSlot(slot, { allowNeutralAnchor: true, signal: linkedSignal })
        )
      } else {
        await Promise.all(
          wave2.map((slot) =>
            executeOneSlot(slot, { allowNeutralAnchor: true, signal: params.signal })
          )
        )
      }
    }

    // Wave 3: Non-fatal Gemini Vision audit + CSD per-slot same-category scoring
    const skippedQuota = params.hasSkippedQuotaItems?.() ?? false
    if (
      !skipAudit &&
      !params.isCancelled() &&
      !params.signal.aborted &&
      !skippedQuota &&
      (succeededSamples.length > 0 || params.allowAuditWithDiskOnly)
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
          params.onAuditProgress('正在执行跨品类风格体检与 CSD 相似度打分…')
          const latestPack = styleStore.loadStylePack(pack.id, findReferencingGames) || pack
          const auditRes = await svc.auditStyleBenchmarks({
            pack: latestPack,
            samples: auditSamples.map((s) => ({
              slot: s.slot,
              labelZh: s.labelZh,
              imageDataUrl: s.imageDataUrl,
            })),
            settings,
            signal: params.signal,
            callLabel: 'style-audit',
          })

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
              signal: params.signal,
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

          if (!params.isCancelled() && !params.signal.aborted) {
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
          if (isAbortError(auditErr) || params.isCancelled()) throw auditErr
          console.warn(
            `[styleJobs] auditStyleBenchmarks skipped (non-fatal): ${formatGeminiError(auditErr)}`
          )
        }
      }
    }

    return { completedSlots: succeededSamples.map((s) => s.slot) }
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
      assertStylePackEditable(view, '生成或重绘风格试样')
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
      const scheduledSlots = input.slots.filter((slot) => Boolean(helpers.getItem(slot)))

      await executeBenchmarkSuite({
        pack,
        slots: scheduledSlots,
        customPrompts: input.customPrompts,
        skipAudit: input.skipAudit,
        imageSize: input.imageSize,
        settings,
        jobId: helpers.job.id,
        signal: helpers.signal,
        isCancelled: helpers.isCancelled,
        hasSkippedQuotaItems: () => helpers.job.items.some((item) => item.state === 'skipped'),
        onAuditProgress: (msg) => helpers.reportProgress(msg),
        runSlot: async (slot, fn) => {
          await helpers.runItem(slot, async (itemCtx) => {
            await fn(itemCtx)
          })
        },
      })
    },
  })

  // --------------------------------------------------------------------------
  // 5. style.brainstorm (No-ref 1-sentence start -> 4 distinct style directions + previews)
  // --------------------------------------------------------------------------
  interface StyleBrainstormPrepared {
    stylePackId: string
    prompt: string
    artRoute: StyleArtRoute
    portraitRoute: StylePortraitRoute
    previewCategory: StyleAssetCategory
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const brainstormJob = defineJobKind<
    z.infer<typeof styleBrainstormInputSchema>,
    StyleBrainstormPrepared
  >({
    kind: 'style.brainstorm',
    step: 'start',
    input: styleBrainstormInputSchema,
    locks: (input) => [`style:${input.stylePackId}`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) {
        throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      }
      assertStylePackEditable(view, '无图发散风格方向')
      assertStepReady(STYLE_STEPS, view.progress, 'start')

      const artRoute: StyleArtRoute = view.isChassisLocked
        ? view.techSpecs.artRoute
        : input.artRoute ?? view.techSpecs.artRoute
      const portraitRoute: StylePortraitRoute =
        input.portraitRoute ?? view.techSpecs.portraitRoute ?? 'match_game'
      const previewCategory: StyleAssetCategory = input.previewCategory ?? 'character'
      const imageSize: GeminiImageSize = input.imageSize ?? '1K'

      return {
        title: `无图起手发散 4 个风格方向：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'start' },
        input: {
          stylePackId: view.id,
          prompt: input.prompt.trim(),
          artRoute,
          portraitRoute,
          previewCategory,
          imageSize,
          ...(input.models ? { models: input.models } : {}),
        },
        items: [
          { key: 'propose', label: 'Gemini 构思 4 个差异风格方向' },
          { key: 'dir_0', label: '渲染方向 1 预览图' },
          { key: 'dir_1', label: '渲染方向 2 预览图' },
          { key: 'dir_2', label: '渲染方向 3 预览图' },
          { key: 'dir_3', label: '渲染方向 4 预览图' },
        ],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)
      const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
      if (!pack) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

      let proposals: StyleDirectionProposal[] = Array.isArray(pack.brainstormProposals)
        ? pack.brainstormProposals.map((p) => ({ ...p }))
        : []
      if (helpers.getItem('propose')) {
        proposals = []
        await helpers.runItem('propose', async (itemCtx) => {
          itemCtx.setProgress('正在从一句话描述构思 4 个视觉差异明显的风格方向…')
          const res = await svc.brainstormStyleDirections({
            prompt: input.prompt,
            artRoute: input.artRoute,
            portraitRoute: input.portraitRoute,
            previewCategory: input.previewCategory,
            settings,
            signal: itemCtx.signal,
            callLabel: 'style-brainstorm',
          })
          proposals = res.proposals
          // Persist proposals immediately so partial-failure retries can resume image rendering cleanly
          if (!helpers.isCancelled() && proposals.length > 0) {
            styleStore.saveBrainstormProposals(pack.id, proposals, findReferencingGames)
          }
        })
      }

      if (helpers.isCancelled()) return
      if (proposals.length === 0) {
        throw new Error('缺少已构思的候选风格方向，请重新执行无图发散。')
      }

      const rendered: StyleDirectionProposal[] = proposals.map((p) => ({ ...p }))
      await Promise.all(
        [0, 1, 2, 3].map(async (idx) => {
          const itemKey = `dir_${idx}`
          if (!helpers.getItem(itemKey)) return
          const prop = rendered[idx]
          if (!prop) {
            helpers.updateItem(itemKey, {
              state: 'succeeded',
              cancellable: false,
              progressMessage: '无额外候选方向',
            })
            return
          }
          if (prop.imageUrl && prop.versionId) {
            helpers.updateItem(itemKey, {
              state: 'succeeded',
              versionId: prop.versionId,
              cancellable: false,
              progressMessage: '已从本地恢复',
            })
            return
          }
          await helpers.runItem(itemKey, async (itemCtx) => {
            itemCtx.setProgress(`正在渲染方向「${prop.title}」…`)
            const syntheticPack = {
              ...pack,
              techSpecs: {
                ...pack.techSpecs,
                artRoute: prop.artRoute,
                portraitRoute: prop.portraitRoute,
                sourceRenderMode:
                  prop.artRoute === 'pixel' ? ('native_pixel' as const) : ('hd_2d_art' as const),
              },
              tags: prop.tags,
            }
            const callLabel = `brainstorm-${idx}`
            const res = await svc.generateIterationSampleImage({
              pack: syntheticPack,
              category: prop.previewCategory,
              subjectPrompt: prop.previewPrompt,
              imageSize: input.imageSize,
              taskKind: 'style_explore',
              signal: itemCtx.signal,
              callLabel,
            })
            if (helpers.isCancelled()) return

            const pngBuffer = dataUrlToBuffer(res.imageDataUrl)
            const saved = styleStore.saveBrainstormPreviewImage(pack.id, {
              proposalId: prop.id,
              title: prop.title,
              category: prop.previewCategory,
              pngBuffer,
              jobId: helpers.job.id,
              interactionId: res.interactionId || undefined,
            })
            itemCtx.setVersionId(saved.version.id)
            rendered[idx] = {
              ...prop,
              versionId: saved.version.id,
              slot: saved.slot,
              imageUrl: saved.imageUrl,
            }
          })
        })
      )

      if (!helpers.isCancelled()) {
        styleStore.saveBrainstormProposals(pack.id, rendered, findReferencingGames)
      }
    },
  })

  // --------------------------------------------------------------------------
  // 6. style.explore (Controlled 1-2 unlocked dimension micro-variants on fixed subject)
  // --------------------------------------------------------------------------
  interface StyleExplorePrepared {
    stylePackId: string
    roundId: string
    roundNumber: number
    category: StyleAssetCategory
    subjectPrompt: string
    instruction?: string
    count: number
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const exploreJob = defineJobKind<z.infer<typeof styleExploreInputSchema>, StyleExplorePrepared>({
    kind: 'style.explore',
    step: 'iterate',
    input: styleExploreInputSchema,
    locks: (input) => [`style:${input.stylePackId}/iterate`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      assertStylePackEditable(view, '运行微变体探索')
      assertStepReady(STYLE_STEPS, view.progress, 'iterate')

      const count = Math.max(2, Math.min(4, input.count ?? 4))
      const [defaultSubj] = DEFAULT_ITERATION_SUBJECTS[input.category]
      const subjectPrompt = input.subjectPrompt?.trim() || defaultSubj.promptEn
      const roundNumber = (view.exploreRounds?.length ?? 0) + 1
      const roundId = `ex${roundNumber}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`
      const imageSize: GeminiImageSize = input.imageSize ?? '1K'

      return {
        title: `微变体探索 #${roundNumber}（${STYLE_CATEGORY_BY_ID[input.category].shortLabel}）：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'iterate' },
        input: {
          stylePackId: view.id,
          roundId,
          roundNumber,
          category: input.category,
          subjectPrompt,
          ...(input.instruction?.trim() ? { instruction: input.instruction.trim() } : {}),
          count,
          imageSize,
          ...(input.models ? { models: input.models } : {}),
        },
        items: [
          { key: 'propose', label: `规划 ${count} 组受控微变体` },
          ...Array.from({ length: count }, (_, idx) => ({
            key: `var_${idx}`,
            label: `渲染微变体 ${idx + 1}`,
          })),
        ],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)
      const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
      if (!pack) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

      const existingRound = (pack.exploreRounds || []).find((r) => r.id === input.roundId)
      let proposed: StyleExploreVariant[] = existingRound
        ? existingRound.variants.map((v) => ({ ...v }))
        : []
      const jobCostAtRunStart = helpers.job.costUsd
      const baseRoundCost = existingRound?.costUsd ?? 0
      const currentExploreRoundCost = () =>
        Number((baseRoundCost + Math.max(0, helpers.job.costUsd - jobCostAtRunStart)).toFixed(4))

      if (helpers.getItem('propose')) {
        proposed = []
        await helpers.runItem('propose', async (itemCtx) => {
          itemCtx.setProgress('正在规划仅改动 1~2 项未锁定维度的微变体…')
          const res = await svc.proposeExploreVariants({
            pack,
            category: input.category,
            count: input.count,
            instruction: input.instruction,
            previousRounds: pack.exploreRounds || [],
            settings,
            signal: itemCtx.signal,
            callLabel: 'style-explore-propose',
          })
          proposed = res.variants
          // Persist proposed variants immediately so partial-failure retries recover cleanly
          if (!helpers.isCancelled() && proposed.length > 0) {
            styleStore.appendExploreRound(
              pack.id,
              {
                id: input.roundId,
                roundNumber: input.roundNumber,
                createdAt: existingRound?.createdAt ?? new Date().toISOString(),
                category: input.category,
                subjectPrompt: input.subjectPrompt,
                variants: proposed,
                costUsd: currentExploreRoundCost(),
              },
              findReferencingGames
            )
          }
        })
      }

      if (helpers.isCancelled()) return
      if (proposed.length === 0) {
        throw new Error('缺少已规划的微变体方案，请重新发起微变体探索。')
      }

      const rendered: StyleExploreVariant[] = proposed.map((v) => ({ ...v }))
      // Recover any already-saved variant versions from disk so partial retries never lose earlier variants
      const vStore = styleStore.getVersionStore(pack.id)
      const recoveredVariantIntIds: string[] = []
      for (let i = 0; i < rendered.length; i++) {
        const variant = rendered[i]
        if (variant.imageUrl && variant.versionId) continue
        const slot = styleExploreSlot(input.roundId, variant.id)
        const existingEntry = vStore?.active(slot)
        const rel = existingEntry?.files.image
        if (!existingEntry || !rel) continue
        rendered[i] = {
          ...variant,
          versionId: existingEntry.id,
          slot,
          imageUrl: `/api/assets/style/${encodeURIComponent(pack.id)}/v/${encodeURIComponent(existingEntry.id)}/${rel}?scope=styles`,
        }
        if (existingEntry.meta?.interactionId) {
          recoveredVariantIntIds.push(existingEntry.meta.interactionId)
        }
      }
      const persistExploreRoundNow = () => {
        const recoveredCost =
          recoveredVariantIntIds.length > 0
            ? billingStore.sumByInteractionIds(recoveredVariantIntIds)
            : 0
        const round: StyleExploreRound = {
          id: input.roundId,
          roundNumber: input.roundNumber,
          createdAt: existingRound?.createdAt ?? new Date().toISOString(),
          category: input.category,
          subjectPrompt: input.subjectPrompt,
          variants: rendered,
          costUsd: Number(
            Math.max(
              currentExploreRoundCost(),
              baseRoundCost + Math.max(0, helpers.job.costUsd - jobCostAtRunStart) + recoveredCost
            ).toFixed(4)
          ),
        }
        styleStore.appendExploreRound(pack.id, round, findReferencingGames)
      }

      await Promise.all(
        Array.from({ length: input.count }, (_, idx) => idx).map(async (idx) => {
          const itemKey = `var_${idx}`
          if (!helpers.getItem(itemKey)) return
          const variant = rendered[idx]
          if (!variant) {
            helpers.updateItem(itemKey, {
              state: 'succeeded',
              cancellable: false,
              progressMessage: '无额外变体',
            })
            return
          }
          // Skip variants already recovered from disk (`vStore` or prior `exploreRound`) so a
          // crash/cancel between image persistence and item completion never regenerates & double-bills.
          if (variant.imageUrl && variant.versionId) {
            helpers.updateItem(itemKey, {
              state: 'succeeded',
              versionId: variant.versionId,
              cancellable: false,
              progressMessage: '已从本地恢复',
            })
            return
          }
          await helpers.runItem(itemKey, async (itemCtx) => {
            itemCtx.setProgress(`正在同一主图上渲染「${variant.title}」…`)
            const variantTags = applyExploreTagChangesPreservingLocked(
              pack.tags,
              variant.tagChanges
            )
            const callLabel = `explore-${idx}`
            const res = await svc.generateIterationSampleImage({
              pack: { ...pack, tags: variantTags },
              category: input.category,
              subjectPrompt: input.subjectPrompt,
              imageSize: input.imageSize,
              taskKind: 'style_explore',
              signal: itemCtx.signal,
              callLabel,
            })
            if (helpers.isCancelled()) return

            const pngBuffer = dataUrlToBuffer(res.imageDataUrl)
            const saved = styleStore.saveExploreVariantImage(pack.id, {
              roundId: input.roundId,
              variantId: variant.id,
              title: variant.title,
              category: input.category,
              pngBuffer,
              jobId: helpers.job.id,
              interactionId: res.interactionId || undefined,
            })
            itemCtx.setVersionId(saved.version.id)
            rendered[idx] = {
              ...variant,
              versionId: saved.version.id,
              slot: saved.slot,
              imageUrl: saved.imageUrl,
            }
            // Incrementally persist each finished variant so mid-batch cancellation never loses completed work
            persistExploreRoundNow()
          })
        })
      )

      if (!helpers.isCancelled()) {
        persistExploreRoundNow()
      }
    },
  })

  // --------------------------------------------------------------------------
  // 7. style.autoIterate (End-to-end Auto Mode: optional Extract -> Auto Loop -> optional Benchmark)
  // --------------------------------------------------------------------------
  interface StyleAutoIteratePrepared {
    stylePackId: string
    batchId: string
    config: StyleAutoLoopConfig
    referenceIds?: string[]
    sourceGameId?: string
    sourceCharacterId?: string
    extractNote?: string
    preferredArtRoute?: StyleArtRoute
    customSubjects?: Record<string, string>
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const autoIterateJob = defineJobKind<
    z.infer<typeof styleAutoIterateInputSchema>,
    StyleAutoIteratePrepared
  >({
    kind: 'style.autoIterate',
    step: 'iterate',
    input: styleAutoIterateInputSchema,
    locks: (input) => [`style:${input.stylePackId}`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      assertStylePackEditable(view, '启动 Auto 模式')

      const autoExtractFirst = Boolean(input.config.autoExtractFirst)
      const autoRunBenchmark = Boolean(input.config.autoRunBenchmark)
      const benchmarkMode: StyleBenchmarkMode = input.config.benchmarkMode ?? 'full_7_panel'

      if (autoExtractFirst) {
        assertStepReady(STYLE_STEPS, view.progress, 'start')
      } else {
        assertStepReady(STYLE_STEPS, view.progress, 'iterate')
      }

      if (input.sourceGameId && hasUnsafeRawId(input.sourceGameId)) {
        throw new Error('非法来源游戏项目 ID。')
      }
      if (input.sourceCharacterId && hasUnsafeRawId(input.sourceCharacterId)) {
        throw new Error('非法来源角色 ID。')
      }

      const explicitCategories = Array.from(new Set(input.config.categories))
      if (!autoExtractFirst && explicitCategories.length === 0) {
        throw new Error('请至少选择一个要自动打磨的品类。')
      }

      const referenceIds = Array.from(
        new Set(
          input.referenceIds && input.referenceIds.length > 0
            ? input.referenceIds
            : autoExtractFirst && !(input.sourceGameId && input.sourceCharacterId)
              ? view.references.map((r) => r.refId)
              : []
        )
      ).slice(0, MAX_STYLE_EXTRACT_REFERENCES)

      const hasCharRef = Boolean(input.sourceGameId && input.sourceCharacterId)
      if (autoExtractFirst) {
        if (referenceIds.length === 0 && !hasCharRef) {
          throw new Error('开启「自动反推参考图」时，请先上传 1~10 张参考图或选择已有角色定妆图。')
        }
        for (const refId of referenceIds) {
          if (!styleStore.readReferenceDataUrl(view.id, refId)) {
            throw new Error(`未找到参考图 "${refId}"。`)
          }
        }
      }

      const config: StyleAutoLoopConfig = {
        categories: explicitCategories,
        targetOverallScore:
          input.config.targetOverallScore == null
            ? null
            : Math.max(1, Math.min(100, Math.round(input.config.targetOverallScore))),
        targetCsdScore:
          input.config.targetCsdScore != null
            ? Math.max(1, Math.min(100, Math.round(input.config.targetCsdScore)))
            : null,
        maxRounds:
          input.config.maxRounds == null ? null : Math.max(1, Math.round(input.config.maxRounds)),
        maxBudgetUsd:
          input.config.maxBudgetUsd == null
            ? null
            : Number(Math.max(0.05, input.config.maxBudgetUsd).toFixed(2)),
        maxStaleRounds:
          input.config.maxStaleRounds == null
            ? null
            : Math.max(1, Math.round(input.config.maxStaleRounds)),
        autoExtractFirst,
        autoRunBenchmark,
        ...(autoRunBenchmark ? { benchmarkMode } : {}),
      }

      // Guard against unmeetable CSD stop criteria that would cause an infinite paid loop
      if (config.targetCsdScore != null) {
        if (!svc.isCsdScoringEnabled()) {
          throw new Error(
            '无法开启「目标 CSD 相似度」：本地 CSD 评分已在设置中关闭，请先开启或设为不设上限。'
          )
        }
        if (autoExtractFirst) {
          const effectiveRefCategories: StyleReferenceCategory[] = view.references.map(
            (r) => r.category
          )
          // When starting from a character master without saved refs, Stage 1 persists it as 'character'
          if (referenceIds.length === 0 && hasCharRef) {
            effectiveRefCategories.push('character')
          }
          if (effectiveRefCategories.length === 0) {
            throw new Error(
              '无法开启「目标 CSD 相似度」：当前风格包尚未上传参考图，请先上传参考图或将 CSD 目标设为不设上限。'
            )
          }
          if (explicitCategories.length > 0) {
            const couldMatchCategory = effectiveRefCategories.some(
              (cat) => cat === 'auto' || explicitCategories.includes(cat)
            )
            if (!couldMatchCategory) {
              throw new Error(
                '无法开启「目标 CSD 相似度」：当前选定品类下暂无同品类参考图（含自动识别参考图），请先补充对应品类参考图或将 CSD 目标设为不设上限。'
              )
            }
          }
        } else {
          const hasScorableRef = view.references.some(
            (r) => r.category !== 'auto' && explicitCategories.includes(r.category)
          )
          if (!hasScorableRef) {
            throw new Error(
              '无法开启「目标 CSD 相似度」：当前选定品类下暂无同品类参考图，请先上传并标注参考图品类，或将 CSD 目标设为不设上限。'
            )
          }
        }
      }

      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
      const imageSize: GeminiImageSize = input.imageSize ?? '1K'
      const previewCategories = resolveAutoIterationCategories(explicitCategories, view.references)
      const plannedCount = buildPlannedIterationSamples(previewCategories, input.customSubjects).length
      const estimatedExtractCost = autoExtractFirst
        ? estimateExtractCostUsd({
            referenceCount: Math.max(1, referenceIds.length || (hasCharRef ? 1 : 1)),
            model: settings.textModel,
          })
        : 0
      const estimatedRoundCost = estimateIterationRoundCostUsd({
        sampleCount: plannedCount,
        referenceCount: Math.max(view.references.length, referenceIds.length === 0 && hasCharRef ? 1 : 0),
        imageSize,
        model: settings.textModel,
      })
      const minFirstStepCost = Number((estimatedExtractCost + estimatedRoundCost).toFixed(4))
      if (config.maxBudgetUsd != null && minFirstStepCost > config.maxBudgetUsd + 1e-6) {
        throw new Error(
          `首轮预估费用约 $${minFirstStepCost.toFixed(2)} 已超过设定的预算上限 $${config.maxBudgetUsd.toFixed(2)}，请调高预算上限或设为不设上限。`
        )
      }

      const batchId = `auto_batch_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
      const scoreTag =
        config.targetOverallScore != null && config.targetCsdScore != null
          ? `Gemini ≥${config.targetOverallScore} & CSD ≥${config.targetCsdScore}`
          : config.targetOverallScore != null
            ? `目标 ≥${config.targetOverallScore} 分`
            : config.targetCsdScore != null
              ? `CSD ≥${config.targetCsdScore} 分`
              : '目标分不限'
      const roundsTag = config.maxRounds == null ? '轮次不限' : `≤${config.maxRounds} 轮`
      const budgetTag = config.maxBudgetUsd == null ? '预算不限' : `≤$${config.maxBudgetUsd.toFixed(2)}`
      const modePrefix = autoExtractFirst || autoRunBenchmark ? '全流程 Auto' : 'Auto 打磨'

      return {
        title: `${modePrefix}（${scoreTag} · ${roundsTag} · ${budgetTag}）：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'iterate' },
        input: {
          stylePackId: view.id,
          batchId,
          config,
          ...(referenceIds.length > 0 ? { referenceIds } : {}),
          ...(input.sourceGameId ? { sourceGameId: input.sourceGameId } : {}),
          ...(input.sourceCharacterId ? { sourceCharacterId: input.sourceCharacterId } : {}),
          ...(input.extractNote?.trim() ? { extractNote: input.extractNote.trim() } : {}),
          ...(input.preferredArtRoute ? { preferredArtRoute: input.preferredArtRoute } : {}),
          ...(input.customSubjects ? { customSubjects: input.customSubjects } : {}),
          imageSize,
          ...(input.models ? { models: input.models } : {}),
        },
        items: [
          {
            key: 'auto_loop',
            label:
              autoExtractFirst || autoRunBenchmark
                ? '全流程 Auto（反推 → 循环打磨 → 试样）'
                : 'Auto 循环打磨直到达标或触及限制条件',
          },
        ],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

      // Resume cumulative stage state, rounds & spend when retrying the same auto-loop batch
      const initialPack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
      const priorBatch =
        initialPack?.lastAutoLoop &&
        input.batchId &&
        initialPack.lastAutoLoop.batchId === input.batchId
          ? initialPack.lastAutoLoop
          : null

      const startedAt = priorBatch?.startedAt ?? new Date().toISOString()
      let extractedFirst = priorBatch?.extractedFirst ?? false
      let effectiveCategories: StyleAssetCategory[] =
        priorBatch?.effectiveCategories && priorBatch.effectiveCategories.length > 0
          ? [...priorBatch.effectiveCategories]
          : [...input.config.categories]
      let loopCompleted = priorBatch?.loopCompleted ?? false
      let loopStopReason: StyleAutoLoopStopReason | undefined = priorBatch?.loopStopReason
      let loopStopMessage: string | undefined = priorBatch?.loopStopMessage
      let benchmarkCompleted = priorBatch?.benchmarkCompleted ?? false
      const completedBenchmarkSlots = new Set<StyleBenchmarkSlot>(
        priorBatch?.completedBenchmarkSlots ?? []
      )
      let roundsExecuted = priorBatch?.roundsExecuted ?? 0
      let initialScore: number | null = priorBatch?.initialScore ?? null
      let finalScore: number | null = priorBatch?.finalScore ?? null
      let bestScore: number | null = priorBatch?.bestScore ?? null
      let bestRoundId: string | null = priorBatch?.bestRoundId ?? null
      let bestRoundNumber: number | null = priorBatch?.bestRoundNumber ?? null
      let bestRoundScore: number | null = priorBatch?.bestRoundScore ?? null
      let bestRoundCsdScore: number | null = priorBatch?.bestRoundCsdScore ?? null
      let finalCsdScore: number | null = priorBatch?.finalCsdScore ?? null
      let bestCsdScore: number | null = priorBatch?.bestCsdScore ?? null
      let staleRounds = priorBatch?.staleRounds ?? 0

      const pureCsdMode =
        input.config.targetOverallScore === null && input.config.targetCsdScore != null
      const formatBestRoundHint = () =>
        pureCsdMode
          ? `最高第 #${bestRoundNumber ?? '-'} 轮 · CSD ${bestRoundCsdScore ?? bestCsdScore ?? '-'}（Gemini ${bestRoundScore ?? '-'} 分）`
          : `最高第 #${bestRoundNumber ?? '-'} 轮 · ${bestRoundScore ?? bestScore ?? '-'} 分`

      const priorTotalCostUsd = priorBatch?.totalCostUsd ?? 0
      const jobCostAtRunStart = helpers.job.costUsd
      // Reconcile billed interactions across retries regardless of prior `stopReason`
      // (`interrupted`, `error`, `cancelled`, or crash before first checkpoint): any interaction
      // billed in `billingStore` that was not yet included in `priorBatch.accountedInteractionIds`
      // is added back so `maxBudgetUsd` can never be bypassed, while already-accounted IDs are
      // never double-counted.
      const accountedPriorIds = new Set<string>(priorBatch?.accountedInteractionIds ?? [])
      const hasExplicitAccountedList = Array.isArray(priorBatch?.accountedInteractionIds)
      const canRecoverLegacyPrior =
        !priorBatch ||
        hasExplicitAccountedList ||
        priorBatch.stopReason === 'interrupted' ||
        priorBatch.totalCostUsd === 0
      const recoveredCrashedRoundIds = new Set<string>()
      const existingAutoItem = helpers.getItem('auto_loop')
      if (canRecoverLegacyPrior && existingAutoItem?.interactions) {
        for (const recordedId of Object.values(existingAutoItem.interactions)) {
          if (
            recordedId &&
            !accountedPriorIds.has(recordedId) &&
            billingStore.hasInteraction(recordedId)
          ) {
            recoveredCrashedRoundIds.add(recordedId)
          }
        }
      }
      const getCurrentTotalCostUsd = () => {
        const unaccountedIds: string[] = []
        if (canRecoverLegacyPrior) {
          for (const id of recoveredCrashedRoundIds) {
            if (!accountedPriorIds.has(id)) {
              unaccountedIds.push(id)
            }
          }
        }
        const resumedCrashCost =
          unaccountedIds.length > 0 ? billingStore.sumByInteractionIds(unaccountedIds) : 0
        return Number(
          (
            priorTotalCostUsd +
            resumedCrashCost +
            Math.max(0, helpers.job.costUsd - jobCostAtRunStart)
          ).toFixed(6)
        )
      }
      let appliedSuggestionCount = priorBatch?.appliedSuggestionCount ?? 0
      let skippedLockedSuggestionCount = priorBatch?.skippedLockedSuggestionCount ?? 0
      let stopReason: StyleAutoLoopStopReason = loopStopReason ?? 'target_reached'
      let stopMessage = loopStopMessage ?? ''

      const persistSummary = (reason: StyleAutoLoopStopReason, message: string) => {
        const accountedNow = new Set<string>(accountedPriorIds)
        for (const id of recoveredCrashedRoundIds) {
          if (billingStore.hasInteraction(id)) accountedNow.add(id)
        }
        const liveInteractions = helpers.getItem('auto_loop')?.interactions
        if (liveInteractions && helpers.job.costUsd > jobCostAtRunStart) {
          for (const recordedId of Object.values(liveInteractions)) {
            if (recordedId && billingStore.hasInteraction(recordedId)) {
              accountedNow.add(recordedId)
            }
          }
        }
        const summary: StyleAutoLoopSummary = {
          batchId: input.batchId,
          startedAt,
          finishedAt: new Date().toISOString(),
          config: input.config,
          ...(effectiveCategories.length > 0 ? { effectiveCategories } : {}),
          ...(extractedFirst ? { extractedFirst: true } : {}),
          ...(loopCompleted ? { loopCompleted: true } : {}),
          ...(loopStopReason ? { loopStopReason } : {}),
          ...(loopStopMessage ? { loopStopMessage } : {}),
          ...(benchmarkCompleted ? { benchmarkCompleted: true } : {}),
          ...(completedBenchmarkSlots.size > 0
            ? { completedBenchmarkSlots: Array.from(completedBenchmarkSlots) }
            : {}),
          roundsExecuted,
          initialScore,
          finalScore,
          bestScore,
          bestRoundId,
          bestRoundNumber,
          bestRoundScore,
          bestRoundCsdScore,
          finalCsdScore,
          bestCsdScore,
          staleRounds,
          totalCostUsd: Number(getCurrentTotalCostUsd().toFixed(4)),
          accountedInteractionIds: Array.from(accountedNow),
          appliedSuggestionCount,
          skippedLockedSuggestionCount,
          stopReason: reason,
          message,
        }
        try {
          styleStore.updateStylePack(
            input.stylePackId,
            { lastAutoLoop: summary },
            { referencedGames: findReferencingGames(input.stylePackId) },
            findReferencingGames
          )
        } catch {
          // non-fatal summary write
        }
      }

      await helpers.runItem('auto_loop', async (itemCtx) => {
        try {
          // ------------------------------------------------------------------
          // Stage 1 (Optional): Extract initial/incremental tags from references
          // ------------------------------------------------------------------
          if (input.config.autoExtractFirst && !extractedFirst) {
            if (helpers.isCancelled() || itemCtx.signal.aborted) {
              persistSummary('cancelled', '已手动停止，尚未完成参考图反推。')
              return
            }
            const packCheck = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
            if (!packCheck) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
            assertStylePackEditable(packCheck, '执行 Auto 模式参考图反推')

            itemCtx.setProgress('阶段 1 · 正在从参考图反推 8 维度风格标签与品类…')
            const extractOutcome = await executeExtractIntoStylePack({
              scope: helpers.scope,
              stylePackId: input.stylePackId,
              referenceIds: input.referenceIds,
              sourceGameId: input.sourceGameId,
              sourceCharacterId: input.sourceCharacterId,
              note: input.extractNote,
              preferredArtRoute: input.preferredArtRoute,
              persistCharacterRef: true,
              settings,
              signal: itemCtx.signal,
              callLabel: `auto-extract-${input.batchId}`,
              isCancelled: helpers.isCancelled,
            })
            if (!extractOutcome || helpers.isCancelled() || itemCtx.signal.aborted) {
              persistSummary('cancelled', '已手动停止（阶段 1 参考图反推已取消）。')
              return
            }
            extractedFirst = true
            const freshViewAfterExtract = styleStore.getView(input.stylePackId, findReferencingGames)
            effectiveCategories = resolveAutoIterationCategories(
              input.config.categories,
              freshViewAfterExtract?.references ?? []
            )
            persistSummary(
              'interrupted',
              `已完成参考图反推（共 ${extractOutcome.tagCount} 条标签），累计花费 $${getCurrentTotalCostUsd().toFixed(2)}，准备进入自动打磨。`
            )
            itemCtx.setProgress(
              `已完成参考图反推（${extractOutcome.tagCount} 条标签），开始自动循环打磨…`,
              { force: true }
            )
          }

          // Resolve effective categories if still unset (e.g. non-extract path or resumed batch)
          if (effectiveCategories.length === 0) {
            const viewNow = styleStore.getView(input.stylePackId, findReferencingGames)
            effectiveCategories = resolveAutoIterationCategories(
              input.config.categories,
              viewNow?.references ?? []
            )
          }

          // Post-extract CSD guard: make sure effectiveCategories actually have same-category refs
          if (input.config.targetCsdScore != null && !loopCompleted) {
            const viewNow = styleStore.getView(input.stylePackId, findReferencingGames)
            const hasScorableRef = Boolean(
              viewNow?.references.some(
                (r) => r.category !== 'auto' && effectiveCategories.includes(r.category)
              )
            )
            if (!svc.isCsdScoringEnabled() || !hasScorableRef) {
              stopReason = 'error'
              stopMessage = !svc.isCsdScoringEnabled()
                ? '本地 CSD 评分已关闭，无法验证目标 CSD 相似度，已自动停止。'
                : '反推后选定打磨品类下仍无同品类参考图，无法计算 CSD 相似度，已自动停止。'
              persistSummary(stopReason, stopMessage)
              return
            }
          }

          const plannedSamples = buildPlannedIterationSamples(
            effectiveCategories,
            input.customSubjects
          )
          const getEstimatedRoundCostUsd = (refCount: number) =>
            estimateIterationRoundCostUsd({
              sampleCount: plannedSamples.length,
              referenceCount: refCount,
              imageSize: input.imageSize,
              model: settings.textModel,
            })

          // ------------------------------------------------------------------
          // Stage 2: Configurable Auto Restoration Loop
          // ------------------------------------------------------------------
          if (!loopCompleted) {
            while (true) {
              if (helpers.isCancelled() || itemCtx.signal.aborted) {
                stopReason = 'cancelled'
                stopMessage = `已手动停止，共完成 ${roundsExecuted} 轮（最新 ${finalScore ?? '-'} 分）。`
                break
              }

              if (input.config.maxRounds !== null && roundsExecuted >= input.config.maxRounds) {
                stopReason = 'max_rounds'
                stopMessage = `已达最大轮次上限（${input.config.maxRounds} 轮），最新 ${finalScore ?? '-'} 分（${formatBestRoundHint()}）。`
                break
              }

              if (
                input.config.maxStaleRounds != null &&
                roundsExecuted > 0 &&
                staleRounds >= input.config.maxStaleRounds
              ) {
                stopReason = 'max_stale_rounds'
                stopMessage = `连续 ${staleRounds} 轮未超过历史最高分（${formatBestRoundHint()}），已自动止损停止，共跑 ${roundsExecuted} 轮，花费 $${getCurrentTotalCostUsd().toFixed(2)}。`
                break
              }

              const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
              if (!pack) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
              assertStylePackEditable(pack, '继续执行 Auto 模式打磨')

              const packView = styleStore.getView(input.stylePackId, findReferencingGames)
              const refCount = packView?.references.length ?? 0
              const estimatedRoundCostUsd = getEstimatedRoundCostUsd(refCount)
              const batchRoundIdx = roundsExecuted + 1
              const preBilledSamplesForRound = plannedSamples.filter((plan) => {
                const recId = itemCtx.getRecordedInteraction(
                  `auto-${input.batchId}-r${batchRoundIdx}-${plan.key}`
                )
                return Boolean(recId && billingStore.hasInteraction(recId))
              }).length
              const estimatedRemainingThisRoundUsd =
                preBilledSamplesForRound > 0
                  ? estimateIterationRoundCostUsd({
                      sampleCount: Math.max(0, plannedSamples.length - preBilledSamplesForRound),
                      referenceCount: refCount,
                      imageSize: input.imageSize,
                      model: settings.textModel,
                    })
                  : estimatedRoundCostUsd
              const spentBeforeRoundUsd = getCurrentTotalCostUsd()
              if (
                input.config.maxBudgetUsd !== null &&
                (roundsExecuted > 0 || spentBeforeRoundUsd > 0) &&
                spentBeforeRoundUsd + estimatedRemainingThisRoundUsd > input.config.maxBudgetUsd + 1e-6
              ) {
                stopReason = 'max_budget'
                stopMessage = `下一轮预估将超过预算上限（已花 $${spentBeforeRoundUsd.toFixed(2)} / 上限 $${input.config.maxBudgetUsd.toFixed(2)}），已在第 ${roundsExecuted} 轮安全停止，最新 ${finalScore ?? '-'} 分。`
                break
              }

              const roundStartJobCostUsd = helpers.job.costUsd
              const roundNumber = (pack.iterations?.length ?? 0) + 1
              const roundId = `auto_r${roundNumber}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`
              const stepPrefix = `Auto 第 ${batchRoundIdx} 轮（累计 #${roundNumber}）`

              itemCtx.setProgress(`${stepPrefix}：正在仅用标签生成 ${plannedSamples.length} 张样本…`)

              const genResults = await runParallelFailFast(
                plannedSamples,
                itemCtx.signal,
                (plan, linkedSignal) =>
                  generateAndPersistIterationSample({
                    pack,
                    roundId,
                    plan,
                    imageSize: input.imageSize,
                    callLabel: `auto-${input.batchId}-r${batchRoundIdx}-${plan.key}`,
                    jobId: helpers.job.id,
                    itemCtx: { ...itemCtx, signal: linkedSignal },
                    isCancelled: helpers.isCancelled,
                  })
              )
              const generatedList = genResults.filter(
                (item): item is GeneratedIterationSample => Boolean(item)
              )
              for (const sample of generatedList) {
                if (sample.priorBilledInteractionId) {
                  recoveredCrashedRoundIds.add(sample.priorBilledInteractionId)
                }
              }

              if (helpers.isCancelled() || itemCtx.signal.aborted || generatedList.length === 0) {
                stopReason = 'cancelled'
                stopMessage = `已手动停止，共完成 ${roundsExecuted} 轮（最新 ${finalScore ?? '-'} 分）。`
                break
              }

              itemCtx.setProgress(`${stepPrefix}：正在进行 8 维度打分与 CSD 相似度校验…`)
              const evalOutcome = await evaluateScoreAndPersistIterationRound({
                pack,
                roundId,
                roundNumber,
                categories: effectiveCategories,
                generatedList,
                settings,
                callLabel: `auto-${input.batchId}-r${batchRoundIdx}-eval`,
                roundStartJobCostUsd,
                getJobCostUsd: () => helpers.job.costUsd,
                itemCtx,
                isCancelled: helpers.isCancelled,
              })
              if (!evalOutcome) {
                stopReason = 'cancelled'
                stopMessage = `已手动停止，共完成 ${roundsExecuted} 轮（最新 ${finalScore ?? '-'} 分）。`
                break
              }

              const { round, csdAvgScore, csdStatus, firstCsdError } = evalOutcome
              const spentAfterRoundUsd = getCurrentTotalCostUsd()

              // Update plateau (consecutive non-improving rounds) & best-round metadata BEFORE updating bestScore
              const improvedOverall = bestScore === null || round.overallScore > bestScore
              const improvedCsd =
                typeof csdAvgScore === 'number' &&
                (bestCsdScore === null || csdAvgScore > bestCsdScore)

              if (roundsExecuted === 0) {
                staleRounds = 0
              } else {
                const improved = pureCsdMode
                  ? improvedCsd
                  : input.config.targetCsdScore != null
                    ? improvedOverall || improvedCsd
                    : improvedOverall
                staleRounds = improved ? 0 : staleRounds + 1
              }

              const isNewBest = pureCsdMode
                ? bestRoundId == null ||
                  improvedCsd ||
                  (typeof csdAvgScore === 'number' &&
                    bestRoundCsdScore !== null &&
                    csdAvgScore === bestRoundCsdScore &&
                    round.overallScore > (bestRoundScore ?? -1))
                : bestScore === null ||
                  round.overallScore > bestScore ||
                  (round.overallScore === bestScore &&
                    typeof csdAvgScore === 'number' &&
                    csdAvgScore > (bestRoundCsdScore ?? -1))

              if (isNewBest) {
                bestRoundId = round.id
                bestRoundNumber = round.roundNumber
                bestRoundScore = round.overallScore
                bestRoundCsdScore = csdAvgScore
              }

              roundsExecuted += 1
              if (initialScore === null) initialScore = round.overallScore
              finalScore = round.overallScore
              bestScore =
                bestScore === null ? round.overallScore : Math.max(bestScore, round.overallScore)
              finalCsdScore = csdAvgScore
              if (typeof csdAvgScore === 'number') {
                bestCsdScore =
                  bestCsdScore === null ? csdAvgScore : Math.max(bestCsdScore, csdAvgScore)
              }

              // Checkpoint cumulative rounds & budget after every completed round so retries never reset to 0
              persistSummary(
                'interrupted',
                `Auto 进度已保存：已完成第 ${roundsExecuted} 轮（综合 ${round.overallScore} 分），累计花费 $${spentAfterRoundUsd.toFixed(2)}。`
              )

              // Guard against runtime CSD failure when targetCsdScore is required
              if (input.config.targetCsdScore != null && csdStatus !== 'scored') {
                stopReason = 'error'
                stopMessage = `第 ${roundsExecuted} 轮无法计算 CSD 相似度（${
                  firstCsdError || (csdStatus === 'disabled' ? 'CSD 已关闭' : '缺少同品类参考图')
                }），为避免无止境空跑已自动停止。`
                break
              }

              // Check score targets (only when at least one score threshold is enabled)
              const hasScoreTarget =
                input.config.targetOverallScore != null || input.config.targetCsdScore != null
              const geminiMet =
                input.config.targetOverallScore == null ||
                round.overallScore >= input.config.targetOverallScore
              const csdMet =
                input.config.targetCsdScore == null ||
                (typeof csdAvgScore === 'number' && csdAvgScore >= input.config.targetCsdScore)

              if (hasScoreTarget && geminiMet && csdMet) {
                stopReason = 'target_reached'
                const metParts: string[] = []
                if (input.config.targetOverallScore != null) {
                  metParts.push(`Gemini ${round.overallScore}/${input.config.targetOverallScore}`)
                }
                if (input.config.targetCsdScore != null) {
                  metParts.push(`CSD ${csdAvgScore}/${input.config.targetCsdScore}`)
                }
                stopMessage = `已达到目标分数（${metParts.join(' · ')}），共跑 ${roundsExecuted} 轮，花费 $${spentAfterRoundUsd.toFixed(2)}。`
                break
              }

              if (input.config.maxRounds !== null && roundsExecuted >= input.config.maxRounds) {
                stopReason = 'max_rounds'
                stopMessage = `已跑满 ${input.config.maxRounds} 轮上限，最新 ${finalScore} 分（${formatBestRoundHint()}），花费 $${spentAfterRoundUsd.toFixed(2)}。`
                break
              }

              if (input.config.maxStaleRounds != null && staleRounds >= input.config.maxStaleRounds) {
                stopReason = 'max_stale_rounds'
                stopMessage = `连续 ${staleRounds} 轮未超过历史最高分（${formatBestRoundHint()}），已自动止损停止，共跑 ${roundsExecuted} 轮，花费 $${spentAfterRoundUsd.toFixed(2)}。`
                break
              }

              if (
                input.config.maxBudgetUsd !== null &&
                spentAfterRoundUsd + estimatedRoundCostUsd > input.config.maxBudgetUsd + 1e-6
              ) {
                stopReason = 'max_budget'
                stopMessage = `下一轮将超过预算上限（已花 $${spentAfterRoundUsd.toFixed(2)} / 上限 $${input.config.maxBudgetUsd.toFixed(2)}），共跑 ${roundsExecuted} 轮，最新 ${finalScore} 分（${formatBestRoundHint()}）。`
                break
              }

              if (helpers.isCancelled() || itemCtx.signal.aborted) {
                stopReason = 'cancelled'
                stopMessage = `已手动停止，共完成 ${roundsExecuted} 轮（最新 ${finalScore ?? '-'} 分）。`
                break
              }

              // Apply all unlocked suggestions to prepare next round
              const applied = styleStore.autoAcceptUnlockedSuggestions(
                pack.id,
                roundId,
                findReferencingGames
              )
              appliedSuggestionCount += applied.appliedCount
              skippedLockedSuggestionCount += applied.skippedLockedCount

              if (applied.appliedCount === 0) {
                stopReason = 'no_applicable_suggestions'
                stopMessage = `第 ${roundsExecuted} 轮（${finalScore} 分）没有可自动应用的未锁定标签建议，已自动停止。`
                break
              }

              // Checkpoint again after auto-accept so suggestion counts stay accurate across retries
              persistSummary(
                'interrupted',
                `Auto 进度已保存：已完成第 ${roundsExecuted} 轮（综合 ${round.overallScore} 分），已自动采纳 ${applied.appliedCount} 条建议，累计花费 $${spentAfterRoundUsd.toFixed(2)}。`
              )

              // Force-emit progress marker `已完成` so live UI refreshes `styles.get` even on fast rounds (<1s)
              itemCtx.setProgress(
                `已完成第 ${roundsExecuted} 轮（综合 ${round.overallScore} 分${
                  typeof csdAvgScore === 'number' ? ` / CSD ${csdAvgScore}` : ''
                }），已自动采纳 ${applied.appliedCount} 条建议，继续下一轮…`,
                { force: true }
              )
            }

            if (stopReason !== 'cancelled' && stopReason !== 'error') {
              loopCompleted = true
              loopStopReason = stopReason
              loopStopMessage = stopMessage
            }
          }

          // ------------------------------------------------------------------
          // Stage 3 (Optional): Automatically generate benchmark suite & audit
          // ------------------------------------------------------------------
          if (
            input.config.autoRunBenchmark &&
            loopCompleted &&
            !benchmarkCompleted &&
            stopReason !== 'cancelled' &&
            stopReason !== 'error' &&
            !helpers.isCancelled() &&
            !itemCtx.signal.aborted
          ) {
            const benchMode: StyleBenchmarkMode = input.config.benchmarkMode ?? 'full_7_panel'
            const benchSlots: StyleBenchmarkSlot[] =
              benchMode === 'character_pair'
                ? ['neutral_char', 'contrast_char']
                : orderBenchmarkSlots(STYLE_BENCHMARK_SLOTS)
            // Skip slots already finished and persisted on disk from an earlier Stage 3 attempt
            const remainingBenchSlots = benchSlots.filter(
              (slot) =>
                !completedBenchmarkSlots.has(slot) ||
                !styleStore.readStyleAnchorDataUrl(input.stylePackId, slot)
            )
            const estBenchmarkUsd = estimateBenchmarkCostUsd({
              slotCount: remainingBenchSlots.length,
              auditImageCount: benchSlots.length,
              imageSize: input.imageSize,
              model: settings.textModel,
            })
            const spentBeforeBenchUsd = getCurrentTotalCostUsd()

            const latestPackForBench = styleStore.loadStylePack(
              input.stylePackId,
              findReferencingGames
            )
            if (!latestPackForBench) {
              throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
            }
            const latestRound =
              latestPackForBench.iterations && latestPackForBench.iterations.length > 0
                ? latestPackForBench.iterations[latestPackForBench.iterations.length - 1]
                : null
            const finalRoundWorseThanBest = Boolean(
              stopReason !== 'target_reached' &&
                bestRoundId &&
                latestRound &&
                bestRoundId !== latestRound.id &&
                (pureCsdMode
                  ? typeof bestRoundCsdScore === 'number' &&
                    (typeof latestRound.csdAvgScore !== 'number' ||
                      latestRound.csdAvgScore < bestRoundCsdScore ||
                      (latestRound.csdAvgScore === bestRoundCsdScore &&
                        typeof bestRoundScore === 'number' &&
                        latestRound.overallScore < bestRoundScore))
                  : typeof bestRoundScore === 'number' &&
                    (latestRound.overallScore < bestRoundScore ||
                      (latestRound.overallScore === bestRoundScore &&
                        typeof bestRoundCsdScore === 'number' &&
                        (typeof latestRound.csdAvgScore !== 'number' ||
                          latestRound.csdAvgScore < bestRoundCsdScore))))
            )

            if (finalRoundWorseThanBest) {
              const latestScoreDesc =
                pureCsdMode && typeof latestRound?.csdAvgScore === 'number'
                  ? `CSD ${latestRound.csdAvgScore}`
                  : `${latestRound?.overallScore ?? '-'} 分`
              stopMessage = `${stopMessage} 当前最后一轮（第 #${latestRound?.roundNumber ?? '-'} 轮 · ${latestScoreDesc}）低于本次最高分轮（${formatBestRoundHint()}），为避免用较低分标签浪费试样费用已跳过自动试样，请先回看历史并一键恢复最高分轮标签后再生成试样。`
            } else if (
              input.config.maxBudgetUsd !== null &&
              spentBeforeBenchUsd + estBenchmarkUsd > input.config.maxBudgetUsd + 1e-6
            ) {
              stopMessage = `${stopMessage} 剩余预算不足以完成${
                remainingBenchSlots.length < benchSlots.length
                  ? `剩余 ${remainingBenchSlots.length} 槽`
                  : ` ${benchSlots.length} 槽`
              }试样（预估约 $${estBenchmarkUsd.toFixed(2)}），已跳过自动试样。`
            } else {
              assertStylePackEditable(latestPackForBench, 'Auto 模式自动生成试样')

              // Checkpoint loop completion BEFORE Stage 3 so a Stage-3 retry skips Stage 1 & Stage 2
              persistSummary(
                'interrupted',
                `${stopMessage} 正在生成 ${benchSlots.length} 槽风格试样并体检…`
              )
              itemCtx.setProgress(
                `已完成打磨（${roundsExecuted} 轮 · ${formatBestRoundHint()}），正在自动生成 ${benchSlots.length} 槽试样…`,
                { force: true }
              )

              await executeBenchmarkSuite({
                pack: latestPackForBench,
                slots: remainingBenchSlots,
                imageSize: input.imageSize,
                settings,
                jobId: helpers.job.id,
                signal: itemCtx.signal,
                isCancelled: helpers.isCancelled,
                failFast: true,
                allowAuditWithDiskOnly: completedBenchmarkSlots.size > 0,
                onAuditProgress: (msg) => itemCtx.setProgress(`阶段 3 试样：${msg}`),
                buildCallLabel: (slot) => `auto-bench-${input.batchId}-${slot}`,
                onRecoveredBilledInteraction: (id) => recoveredCrashedRoundIds.add(id),
                onSlotCompleted: (slot) => {
                  completedBenchmarkSlots.add(slot)
                  persistSummary(
                    'interrupted',
                    `${stopMessage} 已完成 ${completedBenchmarkSlots.size}/${benchSlots.length} 槽试样，正在继续…`
                  )
                },
                runSlot: async (_slot, fn, overrideSignal) => {
                  await fn({
                    signal: overrideSignal ?? itemCtx.signal,
                    getRecordedInteraction: itemCtx.getRecordedInteraction,
                    setProgress: (msg) =>
                      itemCtx.setProgress(
                        `阶段 3 试样（${completedBenchmarkSlots.size}/${benchSlots.length}）：${msg}`
                      ),
                  })
                },
              })

              if (helpers.isCancelled() || itemCtx.signal.aborted) {
                stopReason = 'cancelled'
                stopMessage = `已手动停止（打磨已完成 ${roundsExecuted} 轮，自动试样中途取消）。`
              } else {
                benchmarkCompleted = true
                const finalSpentUsd = getCurrentTotalCostUsd()
                stopMessage = `${stopMessage} 已自动生成 ${benchSlots.length} 槽试样并完成体检（累计花费 $${finalSpentUsd.toFixed(2)}）。`
                itemCtx.setProgress(`已完成自动试样与跨品类体检（${benchSlots.length} 槽）。`, {
                  force: true,
                })
              }
            }
          }

          persistSummary(stopReason, stopMessage)
        } catch (err) {
          if (isAbortError(err) || helpers.isCancelled()) {
            persistSummary(
              'cancelled',
              `已手动停止，共完成 ${roundsExecuted} 轮（最新 ${finalScore ?? '-'} 分）。`
            )
            return
          }
          const stageHint =
            input.config.autoExtractFirst && !extractedFirst
              ? '阶段 1（参考图反推）'
              : loopCompleted && !benchmarkCompleted
                ? '阶段 3（自动试样）'
                : `第 ${roundsExecuted + 1} 轮`
          persistSummary(
            'error',
            `Auto 模式在${stageHint}中断：${formatGeminiError(err)}`
          )
          throw err
        }
      })
    },
  })

  // --------------------------------------------------------------------------
  // 8. style.pitch (16:9 Gameplay Mockup & Key Visual KV)
  // --------------------------------------------------------------------------
  interface StylePitchPrepared {
    stylePackId: string
    slot: StylePitchSlot
    gameId?: string | null
    characterIds: string[]
    customPrompt?: string
    imageSize: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const pitchJob = defineJobKind<z.infer<typeof stylePitchInputSchema>, StylePitchPrepared>({
    kind: 'style.pitch',
    step: 'pitch',
    input: stylePitchInputSchema,
    locks: (input) => [`style:${input.stylePackId}/pitch/${input.slot}`],
    prepare: (input, scope) => {
      requireStylesScope(scope)
      const view = styleStore.getView(input.stylePackId, findReferencingGames)
      if (!view) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)
      assertStepReady(STYLE_STEPS, view.progress, 'pitch')

      if (input.gameId && hasUnsafeRawId(input.gameId)) {
        throw new Error('非法游戏项目 ID。')
      }
      const characterIds = Array.from(new Set(input.characterIds || [])).slice(0, 4)
      for (const cid of characterIds) {
        if (hasUnsafeRawId(cid)) {
          throw new Error(`非法角色 ID "${cid}"。`)
        }
      }
      const imageSize: GeminiImageSize = input.imageSize ?? input.models?.imageSize ?? '2K'
      const slotLabel = STYLE_PITCH_LABELS_ZH[input.slot]

      return {
        title: `生成立项样张（${slotLabel}）：${view.name}`,
        target: { workshop: 'style', assetId: view.id, step: 'pitch', slot: input.slot },
        input: {
          stylePackId: view.id,
          slot: input.slot,
          gameId: input.gameId ?? null,
          characterIds,
          ...(input.customPrompt?.trim() ? { customPrompt: input.customPrompt.trim() } : {}),
          imageSize,
          ...(input.models ? { models: input.models } : {}),
        },
        items: [{ key: input.slot, label: slotLabel }],
      }
    },
    run: async (input, helpers) => {
      requireStylesScope(helpers.scope)
      const pack = styleStore.loadStylePack(input.stylePackId, findReferencingGames)
      if (!pack) throw new Error(`风格包 "${input.stylePackId}" 不存在。`)

      await helpers.runItem(input.slot, async (itemCtx) => {
        const slotLabel = STYLE_PITCH_LABELS_ZH[input.slot]
        itemCtx.setProgress(`正在汇集品类锚点与角色定妆，生成${slotLabel}…`)

        const anchorPriority: StyleBenchmarkSlot[] =
          input.slot === 'mockup_16_9'
            ? ['scene_tile', 'ui_frame', 'prop_item', 'neutral_char']
            : ['portrait', 'scene_tile', 'neutral_char', 'prop_item']

        const categoryAnchors: Array<{ slot: StyleBenchmarkSlot; labelZh: string; dataUrl: string }> =
          []
        for (const aSlot of anchorPriority) {
          if (categoryAnchors.length >= 3) break
          const dataUrl = styleStore.readStyleAnchorDataUrl(pack.id, aSlot)
          if (dataUrl) {
            categoryAnchors.push({
              slot: aSlot,
              labelZh: STYLE_BENCHMARK_LABELS_ZH[aSlot],
              dataUrl,
            })
          }
        }

        const characterRefs: StylePitchCharacterRef[] = []
        if (input.gameId && input.characterIds.length > 0) {
          const preferPortrait = input.slot === 'key_visual'
          for (const charId of input.characterIds) {
            const ref = readCharacterPitchRef(input.gameId, charId, preferPortrait)
            if (ref) characterRefs.push(ref)
          }
        }

        const res = await svc.generateStylePitchImage({
          pack,
          slot: input.slot,
          customPrompt: input.customPrompt,
          categoryAnchors,
          characterRefs,
          imageSize: input.imageSize,
          signal: itemCtx.signal,
          callLabel: `pitch-${input.slot}`,
        })

        if (helpers.isCancelled()) return

        const pngBuffer = dataUrlToBuffer(res.imageDataUrl)
        const saved = styleStore.savePitchVersion(
          pack.id,
          {
            slot: input.slot,
            pngBuffer,
            labelZh: slotLabel,
            prompt: input.customPrompt || '',
            characterIds: characterRefs.map((c) => c.id),
            gameId: input.gameId ?? null,
            jobId: helpers.job.id,
            interactionId: res.interactionId || undefined,
          },
          findReferencingGames
        )
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  return {
    extract: extractJob,
    refine: refineJob,
    iterate: iterateJob,
    benchmark: benchmarkJob,
    brainstorm: brainstormJob,
    explore: exploreJob,
    autoIterate: autoIterateJob,
    pitch: pitchJob,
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
  engine.register(kinds.brainstorm)
  engine.register(kinds.explore)
  engine.register(kinds.autoIterate)
  engine.register(kinds.pitch)
  return kinds
}

/** Default registered Style Lab job kinds bound to the process-wide `jobEngine`. */
export const styleJobKinds = registerStyleJobKinds(jobEngine)
