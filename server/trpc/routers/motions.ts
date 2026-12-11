import fs from 'node:fs'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { CharacterView } from '../../../shared/character.js'
import type { JobScope } from '../../../shared/jobs.js'
import {
  normalizePinnedActions,
  type MotionClipMeta,
  type MotionLoopMode,
} from '../../../shared/types.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  deleteCustomMotion,
  getMotionEntry,
  listMotionLibrary,
  registerCustomMotionFromBuffer,
} from '../../services/motionLibrary.js'
import { sanitizeId } from '../../storage/fsUtils.js'
import { loadGameProject } from '../../storage/gameProjectStore.js'
import { gameProcedure, publicProcedure, router } from '../trpc.js'

const uploadScopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('game'),
    gameId: z.string().trim().min(1, '缺少 gameId。').max(64),
  }),
  z.object({
    kind: z.literal('styles'),
  }),
])

const motionLoopModeSchema = z.enum(['loop', 'oneshot_return', 'oneshot_hold'])

export interface MotionsRouterDeps {
  uploadOptions?: UploadStorageOptions
  verifyGameExists?: (gameId: string) => boolean
}

function validateMotionUploadScope(
  rawScope: JobScope,
  deps: MotionsRouterDeps
): JobScope {
  if (rawScope.kind === 'styles') {
    return rawScope
  }
  const rawGameId = String(rawScope.gameId || '').trim()
  if (
    !rawGameId ||
    rawGameId.startsWith('.') ||
    rawGameId.startsWith('_') ||
    rawGameId.includes('..') ||
    rawGameId.includes('/') ||
    rawGameId.includes('\\') ||
    rawGameId.includes('\0')
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: '非法的游戏项目 ID。',
    })
  }
  const safeGameId = sanitizeId(rawGameId, 'game', 48)
  const verify = deps.verifyGameExists ?? deps.uploadOptions?.verifyGameExists
  const exists = verify ? verify(safeGameId) : Boolean(loadGameProject(safeGameId))
  if (!exists) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `游戏项目 "${safeGameId}" 不存在。`,
    })
  }
  return { kind: 'game', gameId: safeGameId }
}

export function createMotionsRouter(deps: MotionsRouterDeps = {}) {
  const uploadOptions = deps.uploadOptions

  return router({
    list: publicProcedure.query((): MotionClipMeta[] => {
      return listMotionLibrary()
    }),

    create: publicProcedure
      .input(
        z.object({
          uploadId: z.string().trim().min(1, '请先上传 .glb / .bvh 动作文件。').max(128),
          scope: uploadScopeSchema,
          id: z.string().trim().min(1).max(48).optional(),
          labelZh: z.string().trim().min(1, '请填写自定义动作名称。').max(32),
          filename: z.string().trim().min(1, '缺少文件名。').max(128),
          clipName: z.string().trim().max(128).optional(),
          loopMode: motionLoopModeSchema.optional(),
          recommendedFps: z.number().int().min(4).max(24).optional(),
          yawOffsetDeg: z.number().finite().min(-360).max(360).optional(),
          preserveVerticalArc: z.boolean().optional(),
          promptHint: z.string().trim().max(500).optional(),
          description: z.string().trim().max(500).optional(),
        })
      )
      .mutation(({ input }): { motion: MotionClipMeta } => {
        const scope = validateMotionUploadScope(input.scope, deps)
        let filePath: string
        try {
          filePath = resolveUploadFilePath(scope, input.uploadId, uploadOptions)
        } catch (err) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: err instanceof Error ? err.message : '非法的上传文件标识。',
            cause: err,
          })
        }
        if (!fs.existsSync(filePath)) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `未找到上传的动作文件 "${input.uploadId}"，请重新上传。`,
          })
        }

        try {
          const buffer = fs.readFileSync(filePath)
          const motion = registerCustomMotionFromBuffer({
            id: input.id,
            labelZh: input.labelZh,
            filename: input.filename,
            buffer,
            clipName: input.clipName,
            loopMode: input.loopMode as MotionLoopMode | undefined,
            recommendedFps: input.recommendedFps,
            yawOffsetDeg: input.yawOffsetDeg,
            preserveVerticalArc: input.preserveVerticalArc,
            promptHint: input.promptHint,
            description: input.description,
          })
          try {
            fs.unlinkSync(filePath)
          } catch {
            // Ignore cleanup race
          }
          return { motion }
        } catch (err) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: err instanceof Error ? err.message : String(err),
            cause: err,
          })
        }
      }),

    delete: publicProcedure
      .input(
        z.object({
          id: z.string().trim().min(1, '缺少动作 ID。').max(64),
        })
      )
      .mutation(({ input }): { ok: true; id: string } => {
        const ok = deleteCustomMotion(input.id)
        if (!ok) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '仅支持删除用户本地上传的自定义动作（内置 CC0 动作不可删除）。',
          })
        }
        return { ok: true, id: input.id }
      }),

    bind: gameProcedure
      .input(
        z.object({
          characterId: z.string().trim().min(1, '缺少角色 ID。').max(64),
          motionId: z.string().trim().min(1, '缺少动作 ID。').max(48),
          fps: z.number().int().min(1).max(60).optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        const existing = ctx.stores.characters.get(input.characterId)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `角色 "${input.characterId}" 不存在。`,
          })
        }
        const entry = getMotionEntry(input.motionId)
        const nextPinned = normalizePinnedActions(existing.pinnedActions, [input.motionId])
        const nextFps =
          input.fps !== undefined
            ? input.fps
            : existing.actionFps[input.motionId] ?? entry?.meta.recommendedFps

        return ctx.stores.characters.updateConfig(
          input.characterId,
          {
            pinnedActions: nextPinned,
            ...(nextFps !== undefined
              ? { actionFps: { ...existing.actionFps, [input.motionId]: nextFps } }
              : {}),
          },
          {
            capabilities: ctx.capabilities,
            defaultSpriteSize: ctx.stylePack.techSpecs.defaultSpriteSize,
          }
        )
      }),

    unbind: gameProcedure
      .input(
        z.object({
          characterId: z.string().trim().min(1, '缺少角色 ID。').max(64),
          motionId: z.string().trim().min(1, '缺少动作 ID。').max(48),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        const existing = ctx.stores.characters.get(input.characterId)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `角色 "${input.characterId}" 不存在。`,
          })
        }
        const filtered = existing.pinnedActions.filter((act) => act !== input.motionId)
        return ctx.stores.characters.updateConfig(
          input.characterId,
          {
            pinnedActions: normalizePinnedActions(filtered),
          },
          {
            capabilities: ctx.capabilities,
            defaultSpriteSize: ctx.stylePack.techSpecs.defaultSpriteSize,
          }
        )
      }),
  })
}

export const motionsRouter = createMotionsRouter()
