import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { findLockConflict, type JobScope } from '../../../shared/jobs.js'
import { assertStepReady, STYLE_STEPS } from '../../../shared/pipelines.js'
import type {
  StudioWorkspaceConfig,
  StyleAssetCategory,
  StyleBenchmarkQA,
  StyleCapabilities,
  StylePackOverrides,
  StylePackRefInfo,
  StyleTag,
  StyleTechSpecs,
} from '../../../shared/types.js'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import {
  registerStyleJobKinds,
  styleAutoIterateInputSchema,
  styleBenchmarkInputSchema,
  styleBrainstormInputSchema,
  styleExploreInputSchema,
  styleExtractInputSchema,
  styleIterateInputSchema,
  styleJobKinds,
  stylePitchInputSchema,
  styleRefineInputSchema,
  type StyleJobKinds,
} from '../../jobs/kinds/styleJobs.js'
import {
  idSchema,
  styleAssetCategorySchema,
  styleReferenceCategorySchema,
  styleTagSchema,
  styleTechSpecsPatchSchema,
  uploadIdSchema,
  versionIdSchema,
} from '../../schemas/common.js'
import type { UploadStorageOptions } from '../../storage/fsUtils.js'
import { defaultGameProjectStore } from '../../storage/gameProjectStore.js'
import {
  defaultStyleStore,
  type StylePackPatch,
  type StylePackStore,
  type StylePackSummaryWithProgress,
  type StylePackView,
  type StyleReferenceView,
} from '../../storage/stylePackStore.js'
import { assertSafeTrpcId } from '../gameContext.js'
import {
  consumeUploadedFile,
  createJobStarter,
  isPlainObject,
  type JobStartResult,
} from '../routerHelpers.js'
import { publicProcedure, router } from '../trpc.js'

const STYLES_SCOPE: JobScope = { kind: 'styles' }

function assertSafeStylePackId(rawId: string, label = '风格包 ID'): string {
  return assertSafeTrpcId(rawId, label, 'style', 48)
}

const styleIdInputSchema = idSchema('风格包 ID', 128)
const refIdInputSchema = idSchema('参考图 ID')

const styleCapabilitiesPatchSchema = z.custom<Partial<StyleCapabilities>>(
  (v) => isPlainObject(v),
  'capabilities 必须是合法的能力配置对象'
)
const styleOverridesSchema = z.custom<StylePackOverrides>(
  (v) => isPlainObject(v),
  'overrides 必须是合法的继承差量对象'
)
const styleAuditSchema = z.custom<StyleBenchmarkQA>(
  (v) => isPlainObject(v),
  'lastAudit 必须是合法的审计报告对象'
)
const categoryRuleOverridesSchema = z
  .object({
    portrait: z.string().max(600),
    character: z.string().max(600),
    scene: z.string().max(600),
    prop: z.string().max(600),
    icon: z.string().max(600),
    ui: z.string().max(600),
  })
  .partial()

export interface DeleteStylePackResult {
  ok: true
  deletedId: string
}

export interface UploadStyleReferenceResult {
  view: StylePackView
  reference: StyleReferenceView
}

export interface StylesRouterDeps {
  styleStore?: StylePackStore
  findGamesReferencingStylePack?: (stylePackId: string) => StylePackRefInfo[]
  getStudioConfig?: () => StudioWorkspaceConfig
  updateStudioConfig?: (patch: Partial<StudioWorkspaceConfig>) => StudioWorkspaceConfig
  engine?: JobEngine
  kinds?: StyleJobKinds
  uploadOptions?: UploadStorageOptions
}

export function createStylesRouter(deps: StylesRouterDeps = {}) {
  const styleStore = deps.styleStore ?? defaultStyleStore
  const findReferencingGames =
    deps.findGamesReferencingStylePack ?? defaultGameProjectStore.findGamesReferencingStylePack
  const getStudioConfig = deps.getStudioConfig ?? defaultGameProjectStore.getStudioConfig
  const updateStudioConfig = deps.updateStudioConfig ?? defaultGameProjectStore.updateStudioConfig
  const engine = deps.engine ?? jobEngine
  const uploadOptions = deps.uploadOptions
  const kinds =
    deps.kinds ??
    (deps.styleStore || deps.findGamesReferencingStylePack || deps.uploadOptions || deps.engine
      ? registerStyleJobKinds(engine, {
          styleStore,
          findGamesReferencingStylePack: findReferencingGames,
          uploadOptions,
        })
      : styleJobKinds)

  const loadViewOrThrow = (id: string): StylePackView => {
    const view = styleStore.getView(id, findReferencingGames)
    if (!view) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `风格包 "${id}" 不存在。`,
      })
    }
    return view
  }

  const startJob = createJobStarter(engine)

  const assertNoConflictingStyleJob = (safeId: string, actionLabel: string): void => {
    const conflict = engine
      .list(STYLES_SCOPE, { includeHidden: true })
      .find(
        (job) =>
          job.state === 'running' &&
          job.kind !== 'style.pitch' &&
          findLockConflict([`style:${safeId}`], job.locks) !== null
      )
    if (conflict) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: `无法${actionLabel}：该风格包正在运行「${conflict.title}」，请等待完成或先取消该任务。`,
      })
    }
  }

  const assertNoConflictingVersionMutation = (
    safeId: string,
    versionId: string,
    actionLabel: string
  ): void => {
    const slot = styleStore.getVersionStore(safeId)?.get(versionId)?.slot
    if (slot?.startsWith('pitch:')) {
      const pitchSlot = slot.slice('pitch:'.length)
      const pitchConflict = engine
        .list(STYLES_SCOPE, { includeHidden: true })
        .find(
          (job) =>
            job.state === 'running' &&
            job.kind === 'style.pitch' &&
            findLockConflict([`style:${safeId}/pitch/${pitchSlot}`], job.locks) !== null
        )
      if (pitchConflict) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `无法${actionLabel}：该立项样张槽位正在运行「${pitchConflict.title}」，请等待完成或先取消该任务。`,
        })
      }
      return
    }
    assertNoConflictingStyleJob(safeId, actionLabel)
  }

  return router({
    list: publicProcedure.query((): StylePackSummaryWithProgress[] =>
      styleStore.listStylePacks(findReferencingGames)
    ),

    get: publicProcedure
      .input(z.object({ id: styleIdInputSchema, recordLastOpened: z.boolean().optional() }))
      .query(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        const view = loadViewOrThrow(safeId)
        if (input.recordLastOpened === true) {
          const ws = getStudioConfig()
          if (ws.lastOpenedStylePackId !== view.id) {
            updateStudioConfig({ lastOpenedStylePackId: view.id })
          }
        }
        return view
      }),

    create: publicProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(64).optional(),
          name: z.string().trim().min(1, '请输入风格包名称。').max(120),
          techSpecs: styleTechSpecsPatchSchema.optional(),
          tags: z.array(styleTagSchema).max(64).optional(),
          excludedContentTags: z.array(z.string().trim().max(64)).max(48).optional(),
          categoryRuleOverrides: categoryRuleOverridesSchema.optional(),
          capabilities: styleCapabilitiesPatchSchema.optional(),
          sourceSummary: z.string().max(500).optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeCustomId =
          input.id !== undefined ? assertSafeStylePackId(input.id) : undefined
        const created = styleStore.createStylePack({
          ...input,
          status: 'draft',
          techSpecs: input.techSpecs as Partial<StyleTechSpecs> | undefined,
          id: safeCustomId,
          tags: input.tags as StyleTag[] | undefined,
        })
        updateStudioConfig({ lastOpenedStylePackId: created.id })
        return loadViewOrThrow(created.id)
      }),

    update: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          name: z.string().trim().min(1, '风格包名称不能为空。').max(120).optional(),
          techSpecs: styleTechSpecsPatchSchema.optional(),
          tags: z.array(styleTagSchema).max(64).optional(),
          excludedContentTags: z.array(z.string().trim().max(64)).max(48).optional(),
          categoryRuleOverrides: categoryRuleOverridesSchema.optional(),
          capabilities: styleCapabilitiesPatchSchema.optional(),
          overrides: styleOverridesSchema.optional(),
          lastAudit: styleAuditSchema.nullable().optional(),
          sourceSummary: z.string().max(500).optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '保存风格包修改')
        const { id: _omit, ...patch } = input
        const updated = styleStore.updateStylePack(
          safeId,
          patch as StylePackPatch,
          { referencedGames: findReferencingGames(safeId) },
          findReferencingGames
        )
        return loadViewOrThrow(updated.id)
      }),

    derive: publicProcedure
      .input(
        z.object({
          parentId: styleIdInputSchema,
          name: z.string().trim().min(1).max(120).optional(),
          overrides: styleOverridesSchema.optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeParentId = assertSafeStylePackId(input.parentId, '父风格包 ID')
        const derived = styleStore.deriveStylePack(safeParentId, {
          name: input.name,
          overrides: input.overrides,
        })
        updateStudioConfig({ lastOpenedStylePackId: derived.id })
        return loadViewOrThrow(derived.id)
      }),

    clone: publicProcedure
      .input(
        z.object({
          sourceId: styleIdInputSchema,
          name: z.string().trim().min(1).max(120).optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeSourceId = assertSafeStylePackId(input.sourceId, '源风格包 ID')
        const cloned = styleStore.cloneStylePack(safeSourceId, { name: input.name })
        updateStudioConfig({ lastOpenedStylePackId: cloned.id })
        return loadViewOrThrow(cloned.id)
      }),

    detach: publicProcedure
      .input(z.object({ id: styleIdInputSchema }))
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '脱离继承')
        const detached = styleStore.detachStylePack(safeId, findReferencingGames)
        return loadViewOrThrow(detached.id)
      }),

    delete: publicProcedure
      .input(z.object({ id: styleIdInputSchema }))
      .mutation(({ input }): DeleteStylePackResult => {
        const safeId = assertSafeStylePackId(input.id)
        // Check reference/child deletion guards first before cancelling active jobs
        const existingView = loadViewOrThrow(safeId)
        const refGames = findReferencingGames(safeId)
        if (refGames.length > 0) {
          const names = refGames.map((g) => `「${g.name}」`).join('、')
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `风格包「${existingView.name}」正被游戏项目 ${names} 引用，无法删除。`,
          })
        }
        if ((existingView.childStylePacks?.length ?? 0) > 0) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `风格包「${existingView.name}」正被子风格继承，请先删除子风格或使其脱离继承。`,
          })
        }
        // Cancel any in-flight jobs targeting this style pack so they stop burning Gemini quota
        for (const job of engine.list(STYLES_SCOPE, { includeHidden: true })) {
          if (job.state !== 'running') continue
          const targetsPack =
            job.target?.assetId === safeId ||
            job.locks.some((l) => l === `style:${safeId}` || l.startsWith(`style:${safeId}/`))
          if (targetsPack) {
            try {
              engine.cancel(STYLES_SCOPE, job.id)
            } catch {
              // Best-effort cancellation before deletion
            }
          }
        }
        const ok = styleStore.deleteStylePack(safeId, {
          referencedGames: refGames,
        })
        if (!ok) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `风格包 "${safeId}" 不存在。`,
          })
        }
        const ws = getStudioConfig()
        if (ws.lastOpenedStylePackId === safeId) {
          updateStudioConfig({ lastOpenedStylePackId: null })
        }
        return { ok: true, deletedId: safeId }
      }),

    uploadReference: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          uploadId: uploadIdSchema,
          label: z.string().trim().max(120).optional(),
          category: styleReferenceCategorySchema.optional(),
        })
      )
      .mutation(({ input }): UploadStyleReferenceResult => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '上传参考图')
        loadViewOrThrow(safeId)
        const { buffer, extension, mimeType } = consumeUploadedFile(
          STYLES_SCOPE,
          input.uploadId,
          uploadOptions
        )
        return styleStore.addReferenceImage(
          safeId,
          {
            buffer,
            extension,
            mimeType,
            label: input.label,
            category: input.category ?? 'auto',
          },
          findReferencingGames
        )
      }),

    updateReferenceCategory: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          refId: refIdInputSchema,
          category: styleReferenceCategorySchema,
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '修改参考图品类')
        return styleStore.updateReferenceCategory(
          safeId,
          input.refId,
          input.category,
          findReferencingGames
        )
      }),

    removeReference: publicProcedure
      .input(z.object({ id: styleIdInputSchema, refId: refIdInputSchema }))
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '移除参考图')
        return styleStore.removeReferenceImage(safeId, input.refId, findReferencingGames)
      }),

    decideSuggestion: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          roundId: idSchema('轮次 ID'),
          suggestionId: idSchema('建议 ID'),
          decision: z.enum(['accepted', 'rejected']),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '处理标签建议')
        return styleStore.decideIterationSuggestion(
          safeId,
          {
            roundId: input.roundId,
            suggestionId: input.suggestionId,
            decision: input.decision,
          },
          findReferencingGames
        )
      }),

    restoreIterationRound: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          roundId: idSchema('轮次 ID'),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '恢复历史打磨轮次标签')
        return styleStore.restoreIterationRound(safeId, input.roundId, findReferencingGames)
      }),

    lock: publicProcedure
      .input(z.object({ id: styleIdInputSchema, locked: z.boolean().default(true) }))
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, input.locked ? '锁定风格包' : '解锁风格包')
        const current = loadViewOrThrow(safeId)
        if (input.locked) {
          assertStepReady(STYLE_STEPS, current.progress, 'lock')
        }
        const updated = styleStore.updateStylePack(
          safeId,
          { status: input.locked ? 'locked' : 'draft' },
          { referencedGames: findReferencingGames(safeId) },
          findReferencingGames
        )
        return loadViewOrThrow(updated.id)
      }),

    activateVersion: publicProcedure
      .input(z.object({ id: styleIdInputSchema, versionId: versionIdSchema }))
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingVersionMutation(safeId, input.versionId, '切换生效版本')
        return styleStore.activateVersion(safeId, input.versionId, findReferencingGames)
      }),

    starVersion: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingVersionMutation(safeId, input.versionId, '标记星标版本')
        return styleStore.starVersion(
          safeId,
          input.versionId,
          input.starred,
          findReferencingGames
        )
      }),

    deleteVersion: publicProcedure
      .input(z.object({ id: styleIdInputSchema, versionId: versionIdSchema }))
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingVersionMutation(safeId, input.versionId, '删除历史版本')
        return styleStore.deleteVersion(safeId, input.versionId, findReferencingGames)
      }),

    extract: publicProcedure
      .input(styleExtractInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        const normalized =
          input.stylePackId !== undefined
            ? { ...input, stylePackId: assertSafeStylePackId(input.stylePackId) }
            : input
        return startJob(kinds.extract, STYLES_SCOPE, normalized)
      }),

    refine: publicProcedure
      .input(styleRefineInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        return startJob(kinds.refine, STYLES_SCOPE, {
          ...input,
          stylePackId: assertSafeStylePackId(input.stylePackId),
        })
      }),

    iterate: publicProcedure
      .input(styleIterateInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        return startJob(kinds.iterate, STYLES_SCOPE, {
          ...input,
          stylePackId: assertSafeStylePackId(input.stylePackId),
        })
      }),

    runBenchmark: publicProcedure
      .input(styleBenchmarkInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        return startJob(kinds.benchmark, STYLES_SCOPE, {
          ...input,
          stylePackId: assertSafeStylePackId(input.stylePackId),
        })
      }),

    brainstorm: publicProcedure
      .input(styleBrainstormInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        return startJob(kinds.brainstorm, STYLES_SCOPE, {
          ...input,
          stylePackId: assertSafeStylePackId(input.stylePackId),
        })
      }),

    applyBrainstormProposal: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          proposalId: idSchema('方向 ID'),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '采用备选风格方向')
        return styleStore.applyBrainstormProposal(safeId, input.proposalId, findReferencingGames)
      }),

    deriveFromBrainstormProposal: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          proposalId: idSchema('方向 ID'),
          name: z.string().trim().min(1).max(120).optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        const derivedView = styleStore.deriveFromBrainstormProposal(
          safeId,
          { proposalId: input.proposalId, name: input.name },
          findReferencingGames
        )
        updateStudioConfig({ lastOpenedStylePackId: derivedView.id })
        return derivedView
      }),

    explore: publicProcedure
      .input(styleExploreInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        return startJob(kinds.explore, STYLES_SCOPE, {
          ...input,
          stylePackId: assertSafeStylePackId(input.stylePackId),
        })
      }),

    voteExploreVariant: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          roundId: idSchema('探索轮次 ID'),
          variantId: idSchema('变体 ID'),
          vote: z.enum(['liked', 'disliked']).nullable(),
        })
      )
      .mutation(({ input }): StylePackView => {
        const safeId = assertSafeStylePackId(input.id)
        assertNoConflictingStyleJob(safeId, '记录微变体偏好')
        return styleStore.voteExploreVariant(
          safeId,
          {
            roundId: input.roundId,
            variantId: input.variantId,
            vote: input.vote,
          },
          findReferencingGames
        )
      }),

    autoIterate: publicProcedure
      .input(styleAutoIterateInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        return startJob(kinds.autoIterate, STYLES_SCOPE, {
          ...input,
          stylePackId: assertSafeStylePackId(input.stylePackId),
        })
      }),

    generatePitch: publicProcedure
      .input(stylePitchInputSchema)
      .mutation(({ input }): Promise<JobStartResult> => {
        return startJob(kinds.pitch, STYLES_SCOPE, {
          ...input,
          stylePackId: assertSafeStylePackId(input.stylePackId),
        })
      }),
  })
}

export const stylesRouter = createStylesRouter()
export type StylesRouter = ReturnType<typeof createStylesRouter>
