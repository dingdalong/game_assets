import fs from 'node:fs'
import path from 'node:path'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import {
  getApiKey,
  getKeySource,
  getMaskedApiKey,
  getModelSettings,
  getNetworkProxyStatus,
  saveApiKeyToLocalEnv,
  saveProxyUrlToLocalEnv,
  updateModelSettings,
} from '../../config.js'
import { formatGeminiError, testGeminiConnection } from '../../services/geminiClient.js'
import { getStudioConfig, updateStudioConfig } from '../../storage/gameProjectStore.js'
import type {
  ModelSettings,
  NetworkProxyStatus,
  StudioStatusResponse,
  StudioWorkspaceConfig,
} from '../../../shared/types.js'
import { publicProcedure, redactSensitiveText, router } from '../trpc.js'

function readInstalledSdkVersion(): string {
  try {
    const pkgPath = path.join(process.cwd(), 'node_modules', '@google', 'genai', 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string }
      return pkg.version || 'unknown'
    }
  } catch {
    // ignore
  }
  return '3.x'
}

const modelSettingsPatchSchema = z.object({
  imageModel: z.literal('gemini-nano-banana-3').optional(),
  textModel: z
    .enum(['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-argon', 'gemini-3.5-flash-lite'])
    .optional(),
  videoModel: z.literal('gemini-omni-1.2-flash').optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
  batchImageSize: z.enum(['1K', '2K', '4K']).optional(),
})

const saveSettingsInputSchema = z.object({
  apiKey: z.string().optional(),
  proxyUrl: z.string().optional(),
  models: modelSettingsPatchSchema.optional(),
})

const testConnectionInputSchema = z
  .object({
    apiKey: z.string().optional(),
    proxyUrl: z.string().optional(),
  })
  .optional()

const syncExportConfigPatchSchema = z.object({
  targetDir: z
    .string()
    .max(512)
    .refine((value) => !value.includes('\0'), '目录路径不能包含非法空字符')
    .optional(),
  preset: z.enum(['godot4', 'unity_phaser', 'all']).optional(),
  createSubfolder: z.boolean().optional(),
})

const updateStudioConfigInputSchema = z.object({
  defaultSyncExport: syncExportConfigPatchSchema.optional(),
  lastOpenedGameId: z.string().max(128).nullable().optional(),
  lastOpenedProjectId: z.string().max(128).nullable().optional(),
  lastOpenedStylePackId: z.string().max(128).nullable().optional(),
  lastOpenedSceneId: z.string().max(128).nullable().optional(),
  qualityTier: z.enum(['preview_1k', 'production_2k']).optional(),
  autoCalibrateOnGenerate: z.boolean().optional(),
})

export type TestConnectionResult =
  | {
      ok: true
      reply: string
      latencyMs: number
      egressLabel: string
    }
  | {
      ok: false
      error: string
    }

export interface SystemRouterDeps {
  getApiKey?: () => string
  getKeySource?: () => 'env' | 'local_file' | 'none'
  getMaskedApiKey?: () => string | null
  getModelSettings?: () => ModelSettings
  getNetworkProxyStatus?: (overrideProxyUrl?: string) => NetworkProxyStatus
  getSdkVersion?: () => string
  saveApiKeyToLocalEnv?: (newKey: string) => void
  saveProxyUrlToLocalEnv?: (rawProxyUrl: string) => NetworkProxyStatus
  updateModelSettings?: (patch: Partial<ModelSettings>) => ModelSettings
  testGeminiConnection?: (
    apiKey: string,
    textModel: string,
    overrideProxyUrl?: string
  ) => Promise<{ ok: boolean; reply: string; latencyMs: number; egressLabel: string }>
  getStudioConfig?: () => StudioWorkspaceConfig
  updateStudioConfig?: (patch: Partial<StudioWorkspaceConfig>) => StudioWorkspaceConfig
}

function scrubErrorText(rawText: string, candidateKey?: string): string {
  let scrubbed = redactSensitiveText(rawText)
  const trimmedKey = candidateKey?.trim()
  if (trimmedKey && trimmedKey.length >= 6 && scrubbed.includes(trimmedKey)) {
    scrubbed = scrubbed.split(trimmedKey).join('••••REDACTED')
  }
  return scrubbed
}

export function createSystemRouter(deps: SystemRouterDeps = {}) {
  const readApiKey = deps.getApiKey ?? getApiKey
  const readKeySource = deps.getKeySource ?? getKeySource
  const readMaskedApiKey = deps.getMaskedApiKey ?? getMaskedApiKey
  const readModelSettings = deps.getModelSettings ?? getModelSettings
  const readNetworkProxyStatus = deps.getNetworkProxyStatus ?? getNetworkProxyStatus
  const readSdkVersion = deps.getSdkVersion ?? readInstalledSdkVersion
  const writeApiKey = deps.saveApiKeyToLocalEnv ?? saveApiKeyToLocalEnv
  const writeProxyUrl = deps.saveProxyUrlToLocalEnv ?? saveProxyUrlToLocalEnv
  const patchModelSettings = deps.updateModelSettings ?? updateModelSettings
  const runConnectionTest = deps.testGeminiConnection ?? testGeminiConnection
  const readStudioConfig = deps.getStudioConfig ?? getStudioConfig
  const patchStudioConfig = deps.updateStudioConfig ?? updateStudioConfig

  const buildStatus = (): StudioStatusResponse => ({
    configured: Boolean(readApiKey()),
    keySource: readKeySource(),
    maskedKey: readMaskedApiKey(),
    models: readModelSettings(),
    sdkVersion: readSdkVersion(),
    network: readNetworkProxyStatus(),
  })

  return router({
    status: publicProcedure.query((): StudioStatusResponse => buildStatus()),

    saveSettings: publicProcedure
      .input(saveSettingsInputSchema)
      .mutation(({ input }): StudioStatusResponse => {
        try {
          if (input.apiKey !== undefined) {
            writeApiKey(input.apiKey)
          }
          if (input.proxyUrl !== undefined) {
            const nextNet = writeProxyUrl(input.proxyUrl)
            console.log(`[PixelForge API] Network Egress updated: ${nextNet.label}`)
          }
          if (input.models !== undefined) {
            patchModelSettings(input.models)
          }
          return buildStatus()
        } catch (err) {
          const message = scrubErrorText(formatGeminiError(err, input.proxyUrl), input.apiKey)
          console.error(`[PixelForge tRPC] !! system.saveSettings failed: ${message}`)
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message,
            cause: err,
          })
        }
      }),

    testConnection: publicProcedure
      .input(testConnectionInputSchema)
      .mutation(async ({ input }): Promise<TestConnectionResult> => {
        const rawKey = input?.apiKey
        const proxyUrl = input?.proxyUrl
        const keyToTest = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : readApiKey()
        const settings = readModelSettings()
        try {
          const result = await runConnectionTest(keyToTest, settings.textModel, proxyUrl)
          return {
            ok: true,
            reply: result.reply,
            latencyMs: result.latencyMs,
            egressLabel: result.egressLabel,
          }
        } catch (err) {
          const safeError = scrubErrorText(formatGeminiError(err, proxyUrl), keyToTest)
          console.error(
            `[PixelForge tRPC] !! system.testConnection failed (model=${settings.textModel}): ${safeError}`
          )
          return {
            ok: false,
            error: safeError,
          }
        }
      }),

    getStudioConfig: publicProcedure.query((): StudioWorkspaceConfig => readStudioConfig()),

    updateStudioConfig: publicProcedure
      .input(updateStudioConfigInputSchema)
      .mutation(({ input }): StudioWorkspaceConfig => {
        try {
          const current = readStudioConfig()
          const patch: Partial<StudioWorkspaceConfig> = {
            ...(input.defaultSyncExport !== undefined
              ? {
                  defaultSyncExport: {
                    ...current.defaultSyncExport,
                    ...input.defaultSyncExport,
                  },
                }
              : {}),
            ...(input.lastOpenedGameId !== undefined
              ? { lastOpenedGameId: input.lastOpenedGameId }
              : {}),
            ...(input.lastOpenedProjectId !== undefined
              ? { lastOpenedProjectId: input.lastOpenedProjectId }
              : {}),
            ...(input.lastOpenedStylePackId !== undefined
              ? { lastOpenedStylePackId: input.lastOpenedStylePackId }
              : {}),
            ...(input.lastOpenedSceneId !== undefined
              ? { lastOpenedSceneId: input.lastOpenedSceneId }
              : {}),
            ...(input.qualityTier !== undefined ? { qualityTier: input.qualityTier } : {}),
            ...(input.autoCalibrateOnGenerate !== undefined
              ? { autoCalibrateOnGenerate: input.autoCalibrateOnGenerate }
              : {}),
          }
          return patchStudioConfig(patch)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          console.error(`[PixelForge tRPC] !! system.updateStudioConfig failed: ${message}`)
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message,
            cause: err,
          })
        }
      }),
  })
}

export const systemRouter = createSystemRouter()
