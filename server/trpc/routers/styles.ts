import fs from 'node:fs'
import path from 'node:path'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import { assertStepReady, StepNotReadyError, STYLE_STEPS } from '../../../shared/pipelines.js'
import type {
  StudioWorkspaceConfig,
  StyleBenchmarkQA,
  StyleBible,
  StyleCapabilities,
  StyleFusionSpec,
  StylePackOverrides,
  StylePackRefInfo,
  StyleTechSpecs,
} from '../../../shared/types.js'
import {
  jobEngine,
  JobLockConflictError,
  type JobEngine,
  type JobKindDefinition,
} from '../../jobs/jobEngine.js'
import {
  registerStyleJobKinds,
  styleBenchmarkInputSchema,
  styleExtractInputSchema,
  styleJobKinds,
  styleRefineInputSchema,
  type StyleJobKinds,
} from '../../jobs/kinds/styleJobs.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import { sanitizeId } from '../../storage/fsUtils.js'
import { defaultGameProjectStore } from '../../storage/gameProjectStore.js'
import {
  defaultStyleStore,
  type StylePackPatch,
  type StylePackStore,
  type StylePackSummaryWithProgress,
  type StylePackView,
  type StyleReferenceView,
} from '../../storage/stylePackStore.js'
import { publicProcedure, router } from '../trpc.js'

const STYLES_SCOPE: JobScope = { kind: 'styles' }

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
}

function assertSafeStylePackId(rawId: string, label = '风格包 ID'): string {
  const trimmed = rawId.trim()
  if (
    !trimmed ||
    trimmed.startsWith('.') ||
    trimmed.startsWith('_') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `非法的${label}。`,
    })
  }
  const cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!cleaned) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `非法的${label}。`,
    })
  }
  return sanitizeId(trimmed, 'style', 48)
}

function mapStyleError(err: unknown): never {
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
  if (message.includes('不存在') || message.includes('未找到')) {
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
    message.includes('无法删除') ||
    message.includes('不能切换') ||
    message.includes('不能修改') ||
    message.includes('不能超过') ||
    message.includes('必须') ||
    message.includes('请先') ||
    message.includes('缺少') ||
    message.includes('至少')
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

function inferImageMimeFromExt(ext: string): string {
  const lower = ext.toLowerCase()
  if (lower === '.jpg' || lower === '.jpeg') return 'image/jpeg'
  if (lower === '.webp') return 'image/webp'
  if (lower === '.gif') return 'image/gif'
  return 'image/png'
}

function consumeUploadedStyleBuffer(
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): { buffer: Buffer; extension: string; mimeType: string } {
  const filePath = resolveUploadFilePath(STYLES_SCOPE, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `上传文件 "${uploadId}" 不存在或已过期，请重新上传。`,
    })
  }
  const buffer = fs.readFileSync(filePath)
  const extension = path.extname(filePath).toLowerCase() || '.png'
  const mimeType = inferImageMimeFromExt(extension)
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup race
  }
  return { buffer, extension, mimeType }
}

const styleIdInputSchema = z.string().trim().min(1, '缺少风格包 ID。').max(128)
const versionIdInputSchema = z.string().trim().min(1, '缺少版本 ID。').max(128)
const uploadIdInputSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
const refIdInputSchema = z.string().trim().min(1, '缺少参考图 ID。').max(64)

const styleFusionSchema = z.custom<StyleFusionSpec>(
  (v) => isPlainObject(v),
  'fusion 必须是合法的对象配置'
)
const styleTechSpecsSchema = z.custom<StyleTechSpecs>(
  (v) => isPlainObject(v),
  'techSpecs 必须是合法的对象配置'
)
const styleBibleSchema = z.custom<StyleBible>(
  (v) => isPlainObject(v),
  'bible 必须是合法的风格圣经对象'
)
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

export interface StyleJobStartResult {
  jobId: string
  job: JobRecord
}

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

  const startStyleJob = async <TInput, TPrepared>(
    kindDef: JobKindDefinition<TInput, TPrepared>,
    input: TInput
  ): Promise<StyleJobStartResult> => {
    try {
      const job = await engine.start(kindDef, STYLES_SCOPE, input)
      return { jobId: job.id, job: job as JobRecord }
    } catch (err) {
      mapStyleError(err)
    }
  }

  return router({
    // --- Queries ---

    list: publicProcedure.query((): StylePackSummaryWithProgress[] =>
      styleStore.listStylePacks(findReferencingGames)
    ),

    get: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          recordLastOpened: z.boolean().optional(),
        })
      )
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

    // --- Synchronous CRUD & Inheritance Operations ---

    create: publicProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(64).optional(),
          name: z.string().trim().min(1, '请输入风格包名称。').max(120),
          status: z.enum(['draft', 'locked']).optional(),
          fusion: styleFusionSchema.optional(),
          techSpecs: styleTechSpecsSchema.optional(),
          bible: styleBibleSchema.optional(),
          capabilities: styleCapabilitiesPatchSchema.optional(),
          sourceSummary: z.string().max(500).optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeCustomId =
            input.id !== undefined ? assertSafeStylePackId(input.id) : undefined
          const created = styleStore.createStylePack({
            ...input,
            id: safeCustomId,
          })
          updateStudioConfig({ lastOpenedStylePackId: created.id })
          return loadViewOrThrow(created.id)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    update: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          name: z.string().trim().min(1, '风格包名称不能为空。').max(120).optional(),
          status: z.enum(['draft', 'locked']).optional(),
          fusion: styleFusionSchema.optional(),
          techSpecs: styleTechSpecsSchema.optional(),
          bible: styleBibleSchema.optional(),
          capabilities: styleCapabilitiesPatchSchema.optional(),
          overrides: styleOverridesSchema.optional(),
          lastAudit: styleAuditSchema.nullable().optional(),
          sourceSummary: z.string().max(500).optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          const { id: _omit, ...patch } = input
          const referencedGames = findReferencingGames(safeId)
          const updated = styleStore.updateStylePack(
            safeId,
            patch as StylePackPatch,
            { referencedGames },
            findReferencingGames
          )
          return loadViewOrThrow(updated.id)
        } catch (err) {
          mapStyleError(err)
        }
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
        try {
          const safeParentId = assertSafeStylePackId(input.parentId, '父风格包 ID')
          const derived = styleStore.deriveStylePack(safeParentId, {
            name: input.name,
            overrides: input.overrides,
          })
          updateStudioConfig({ lastOpenedStylePackId: derived.id })
          return loadViewOrThrow(derived.id)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    clone: publicProcedure
      .input(
        z.object({
          sourceId: styleIdInputSchema,
          name: z.string().trim().min(1).max(120).optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeSourceId = assertSafeStylePackId(input.sourceId, '源风格包 ID')
          const cloned = styleStore.cloneStylePack(safeSourceId, { name: input.name })
          updateStudioConfig({ lastOpenedStylePackId: cloned.id })
          return loadViewOrThrow(cloned.id)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    detach: publicProcedure
      .input(z.object({ id: styleIdInputSchema }))
      .mutation(({ input }): StylePackView => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          const detached = styleStore.detachStylePack(safeId, findReferencingGames)
          return loadViewOrThrow(detached.id)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    delete: publicProcedure
      .input(z.object({ id: styleIdInputSchema }))
      .mutation(({ input }): DeleteStylePackResult => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          const referencedGames = findReferencingGames(safeId)
          const ok = styleStore.deleteStylePack(safeId, { referencedGames })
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
        } catch (err) {
          mapStyleError(err)
        }
      }),

    // --- Reference Image Management (`versionStore` `reference:<refId>`) ---

    uploadReference: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          uploadId: uploadIdInputSchema,
          label: z.string().trim().max(120).optional(),
        })
      )
      .mutation(({ input }): UploadStyleReferenceResult => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          loadViewOrThrow(safeId)
          const { buffer, extension, mimeType } = consumeUploadedStyleBuffer(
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
            },
            findReferencingGames
          )
        } catch (err) {
          mapStyleError(err)
        }
      }),

    removeReference: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          refId: refIdInputSchema,
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          return styleStore.removeReferenceImage(safeId, input.refId, findReferencingGames)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    // --- Step 3 Lock / Unlock ---

    lock: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          locked: z.boolean().default(true),
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          const current = loadViewOrThrow(safeId)
          if (input.locked) {
            assertStepReady(STYLE_STEPS, current.progress, 'lock')
          }
          const referencedGames = findReferencingGames(safeId)
          const updated = styleStore.updateStylePack(
            safeId,
            { status: input.locked ? 'locked' : 'draft' },
            { referencedGames },
            findReferencingGames
          )
          return loadViewOrThrow(updated.id)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    // --- Version Store Management (`benchmark:<slot>`) ---

    activateVersion: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          versionId: versionIdInputSchema,
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          return styleStore.activateVersion(safeId, input.versionId, findReferencingGames)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    starVersion: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          versionId: versionIdInputSchema,
          starred: z.boolean().optional(),
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          return styleStore.starVersion(
            safeId,
            input.versionId,
            input.starred,
            findReferencingGames
          )
        } catch (err) {
          mapStyleError(err)
        }
      }),

    deleteVersion: publicProcedure
      .input(
        z.object({
          id: styleIdInputSchema,
          versionId: versionIdInputSchema,
        })
      )
      .mutation(({ input }): StylePackView => {
        try {
          const safeId = assertSafeStylePackId(input.id)
          return styleStore.deleteVersion(safeId, input.versionId, findReferencingGames)
        } catch (err) {
          mapStyleError(err)
        }
      }),

    // --- Background Job Triggers (all return `{ jobId, job }`, persisted under `styles/_jobs/`) ---

    extract: publicProcedure
      .input(styleExtractInputSchema)
      .mutation(({ input }): Promise<StyleJobStartResult> => {
        const normalized =
          input.stylePackId !== undefined
            ? { ...input, stylePackId: assertSafeStylePackId(input.stylePackId) }
            : input
        return startStyleJob(kinds.extract, normalized)
      }),

    refine: publicProcedure
      .input(styleRefineInputSchema)
      .mutation(({ input }): Promise<StyleJobStartResult> => {
        const safeId = assertSafeStylePackId(input.stylePackId)
        return startStyleJob(kinds.refine, { ...input, stylePackId: safeId })
      }),

    runBenchmark: publicProcedure
      .input(styleBenchmarkInputSchema)
      .mutation(({ input }): Promise<StyleJobStartResult> => {
        const safeId = assertSafeStylePackId(input.stylePackId)
        return startStyleJob(kinds.benchmark, { ...input, stylePackId: safeId })
      }),
  })
}

export const stylesRouter = createStylesRouter()
export type StylesRouter = ReturnType<typeof createStylesRouter>
