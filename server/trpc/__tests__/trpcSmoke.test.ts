import { getTRPCErrorShape, initTRPC, TRPCError } from '@trpc/server'
import { describe, expect, it } from 'vitest'
import { z, ZodError } from 'zod'

interface SmokeContext {
  requestId: string
}

interface NestedDomainConfig {
  name: string
  process: {
    targetSize: number
    outputMode: 'pixel' | 'hd_smooth'
  }
  tags?: string[]
}

function isNestedDomainConfig(val: unknown): val is NestedDomainConfig {
  if (!val || typeof val !== 'object') return false
  const record = val as Record<string, unknown>
  if (typeof record.name !== 'string' || record.name.trim().length === 0) return false
  const proc = record.process as Record<string, unknown> | undefined
  if (!proc || typeof proc !== 'object') return false
  if (typeof proc.targetSize !== 'number' || !Number.isFinite(proc.targetSize)) return false
  if (proc.outputMode !== 'pixel' && proc.outputMode !== 'hd_smooth') return false
  return true
}

const t = initTRPC.context<SmokeContext>().create({
  errorFormatter({ shape, error }) {
    const rawFlattened = error.cause instanceof ZodError ? z.flattenError(error.cause) : null
    const zodError = rawFlattened
      ? {
          formErrors: rawFlattened.formErrors,
          fieldErrors: rawFlattened.fieldErrors as Record<string, string[] | undefined>,
        }
      : null
    const friendlyMessage = zodError
      ? '请求参数校验失败'
      : error.message.includes('429')
        ? '上游限流，请稍后重试'
        : shape.message

    return {
      ...shape,
      message: friendlyMessage,
      data: {
        ...shape.data,
        zodError,
      },
    }
  },
})

const smokeRouter = t.router({
  ping: t.procedure
    .input(
      z.object({
        gameId: z.string().min(2),
        limit: z.number().int().min(1).max(100).default(10),
      })
    )
    .query(({ input, ctx }) => ({
      requestId: ctx.requestId,
      gameId: input.gameId,
      limit: input.limit,
    })),

  updateDomain: t.procedure
    .input(
      z.object({
        assetId: z.string().min(1),
        config: z.custom<NestedDomainConfig>(
          isNestedDomainConfig,
          'config 必须包含非空 name 与有效的 process 配置'
        ),
      })
    )
    .mutation(({ input }) => ({
      assetId: input.assetId,
      targetSize: input.config.process.targetSize,
      outputMode: input.config.process.outputMode,
      tags: input.config.tags ?? [],
    })),

  failUpstream: t.procedure.mutation(() => {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: 'HTTP 429 RESOURCE_EXHAUSTED',
    })
  }),
})

const createCaller = t.createCallerFactory(smokeRouter)

describe('tRPC v11 + Zod v4 smoke', () => {
  it('handles typed query input, defaults, and context via createCaller', async () => {
    const caller = createCaller({ requestId: 'req_smoke_1' })
    const res = await caller.ping({ gameId: 'rpg_01' })

    expect(res).toEqual({
      requestId: 'req_smoke_1',
      gameId: 'rpg_01',
      limit: 10,
    })
  })

  it('validates and preserves deeply nested domain objects via z.custom<T>()', async () => {
    const caller = createCaller({ requestId: 'req_smoke_2' })
    const payload: NestedDomainConfig = {
      name: 'knight_hero',
      process: {
        targetSize: 128,
        outputMode: 'hd_smooth',
      },
      tags: ['melee', 'armor'],
    }

    const res = await caller.updateDomain({
      assetId: 'char_01',
      config: payload,
    })

    expect(res).toEqual({
      assetId: 'char_01',
      targetSize: 128,
      outputMode: 'hd_smooth',
      tags: ['melee', 'armor'],
    })
  })

  it('rejects invalid z.custom<T>() payloads with BAD_REQUEST and ZodError cause', async () => {
    const caller = createCaller({ requestId: 'req_smoke_3' })
    let caught: unknown

    try {
      await caller.updateDomain({
        assetId: 'char_01',
        config: { name: '', process: { targetSize: Number.NaN, outputMode: 'pixel' } },
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(TRPCError)
    const trpcErr = caught as TRPCError
    expect(trpcErr.code).toBe('BAD_REQUEST')
    expect(trpcErr.cause).toBeInstanceOf(ZodError)

    const shape = getTRPCErrorShape({
      config: smokeRouter._def._config,
      error: trpcErr,
      type: 'mutation',
      path: 'updateDomain',
      input: { assetId: 'char_01', config: {} },
      ctx: { requestId: 'req_smoke_3' },
    })

    expect(shape.message).toBe('请求参数校验失败')
    expect(shape.data.code).toBe('BAD_REQUEST')
    expect(shape.data.zodError?.fieldErrors.config).toEqual([
      'config 必须包含非空 name 与有效的 process 配置',
    ])
  })

  it('formats standard Zod v4 validation failures via errorFormatter', async () => {
    const caller = createCaller({ requestId: 'req_smoke_4' })
    let caught: unknown

    try {
      await caller.ping({ gameId: 'x', limit: 0 })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(TRPCError)
    const trpcErr = caught as TRPCError
    expect(trpcErr.code).toBe('BAD_REQUEST')
    expect(trpcErr.cause).toBeInstanceOf(ZodError)

    const shape = getTRPCErrorShape({
      config: smokeRouter._def._config,
      error: trpcErr,
      type: 'query',
      path: 'ping',
      input: { gameId: 'x', limit: 0 },
      ctx: { requestId: 'req_smoke_4' },
    })

    expect(shape.message).toBe('请求参数校验失败')
    expect(shape.data.zodError?.fieldErrors.gameId?.length).toBeGreaterThan(0)
    expect(shape.data.zodError?.fieldErrors.limit?.length).toBeGreaterThan(0)
  })

  it('formats non-Zod domain/upstream TRPCError via errorFormatter', async () => {
    const caller = createCaller({ requestId: 'req_smoke_5' })
    let caught: unknown

    try {
      await caller.failUpstream()
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(TRPCError)
    const trpcErr = caught as TRPCError
    expect(trpcErr.code).toBe('TOO_MANY_REQUESTS')

    const shape = getTRPCErrorShape({
      config: smokeRouter._def._config,
      error: trpcErr,
      type: 'mutation',
      path: 'failUpstream',
      input: undefined,
      ctx: { requestId: 'req_smoke_5' },
    })

    expect(shape.message).toBe('上游限流，请稍后重试')
    expect(shape.data.code).toBe('TOO_MANY_REQUESTS')
    expect(shape.data.zodError).toBeNull()
  })
})
