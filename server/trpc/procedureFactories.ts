/**
 * Reusable tRPC procedure factories for game-scoped workshops:
 * - `createGameVersionProcedures`: standard `activateVersion` / `starVersion` / `deleteVersion` triplet
 * - `createGameJobProcedure`: strips `gameId` and dispatches a background job through `JobEngine`
 */

import { z } from 'zod'
import type { JobScope } from '../../shared/jobs.js'
import type { SyncExportFilePayload, SyncExportResult } from '../../shared/types.js'
import type { JobEngine, JobKindDefinition } from '../jobs/jobEngine.js'
import type { UploadStorageOptions } from '../routes/uploadRoutes.js'
import { versionIdSchema } from '../schemas/common.js'
import {
  createGameJobStarter,
  resolveSyncExportFiles,
  syncExportBaseFields,
  type JobStartResult,
} from './routerHelpers.js'
import {
  gameContextMiddleware,
  gameIdInputSchema,
  gameProcedure,
  publicProcedure,
  type GameTrpcContext,
} from './trpc.js'

export interface VersionOperationsStore<TView> {
  activateVersion: (id: string, versionId: string) => TView
  starVersion: (id: string, versionId: string, starred?: boolean) => TView
  deleteVersion: (id: string, versionId: string) => TView
}

export function createGameVersionProcedures<TView>(opts: {
  idSchema: z.ZodString
  getStore: (ctx: GameTrpcContext) => VersionOperationsStore<TView>
  mapResult?: (view: TView, ctx: GameTrpcContext) => TView
}) {
  const map = opts.mapResult ?? ((v: TView) => v)
  return {
    activateVersion: gameProcedure
      .input(z.object({ id: opts.idSchema, versionId: versionIdSchema }))
      .mutation(({ ctx, input }): TView =>
        map(opts.getStore(ctx).activateVersion(input.id, input.versionId), ctx)
      ),

    starVersion: gameProcedure
      .input(
        z.object({
          id: opts.idSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): TView =>
        map(opts.getStore(ctx).starVersion(input.id, input.versionId, input.starred), ctx)
      ),

    deleteVersion: gameProcedure
      .input(z.object({ id: opts.idSchema, versionId: versionIdSchema }))
      .mutation(({ ctx, input }): TView =>
        map(opts.getStore(ctx).deleteVersion(input.id, input.versionId), ctx)
      ),
  }
}

export function createGameSyncExportProcedure<TExtra extends z.ZodRawShape>(opts: {
  extraFields: TExtra
  uploadOptions?: UploadStorageOptions
  execute: (params: {
    ctx: GameTrpcContext
    input: z.infer<z.ZodObject<typeof syncExportBaseFields>> & z.infer<z.ZodObject<TExtra>>
    resolvedFiles: SyncExportFilePayload[]
  }) => SyncExportResult
}) {
  const inputSchema = z.object(syncExportBaseFields).extend(opts.extraFields)
  return publicProcedure
    .input(inputSchema.extend(gameIdInputSchema.shape))
    .use(gameContextMiddleware)
    .mutation(({ ctx, input }): SyncExportResult => {
      const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
      const typedInput = input as unknown as z.infer<z.ZodObject<typeof syncExportBaseFields>> &
        z.infer<z.ZodObject<TExtra>>
      const resolvedFiles = resolveSyncExportFiles(scope, typedInput.files, opts.uploadOptions)
      return opts.execute({ ctx, input: typedInput, resolvedFiles })
    })
}

export function createGameJobProcedure<
  TShape extends z.ZodRawShape,
  TPrepared,
>(
  engine: JobEngine,
  kindDef: JobKindDefinition<z.infer<z.ZodObject<TShape>>, TPrepared>,
  inputSchema: z.ZodObject<TShape>
) {
  const startGameJob = createGameJobStarter(engine)
  return publicProcedure
    .input(inputSchema.extend(gameIdInputSchema.shape))
    .use(gameContextMiddleware)
    .mutation(({ ctx, input }): Promise<JobStartResult> => {
      const { gameId: _gameId, ...jobInput } = input as Record<string, unknown>
      return startGameJob(kindDef, ctx.gameId, jobInput as z.infer<z.ZodObject<TShape>>)
    })
}
