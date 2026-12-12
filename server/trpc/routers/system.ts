import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type {
  CsdModelStatus,
  ModelSettings,
  NetworkProxyStatus,
  StudioStatusResponse,
  StudioWorkspaceConfig,
} from '../../../shared/types.js'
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
import {
  geminiImageModelSchema,
  geminiTextModelSchema,
  geminiVideoModelSchema,
  imageSizeSchema,
} from '../../schemas/common.js'
import { formatGeminiError, testGeminiConnection } from '../../services/geminiClient.js'
import { getCsdModelStatus, triggerCsdModelDownload } from '../../services/styleSimilarity.js'
import { getStudioConfig, updateStudioConfig } from '../../storage/gameProjectStore.js'
import { mapRouterError } from '../routerHelpers.js'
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
  imageModel: geminiImageModelSchema.optional(),
  textModel: geminiTextModelSchema.optional(),
  videoModel: geminiVideoModelSchema.optional(),
  imageSize: imageSizeSchema.optional(),
  batchImageSize: imageSizeSchema.optional(),
})

const saveSettingsInputSchema = z.object({
  apiKey: z.string().max(512).optional(),
  proxyUrl: z.string().max(512).optional(),
  models: modelSettingsPatchSchema.optional(),
})

const testConnectionInputSchema = z
  .object({
    apiKey: z.string().max(512).optional(),
    proxyUrl: z.string().max(512).optional(),
    textModel: geminiTextModelSchema.optional(),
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
  lastOpenedStylePackId: z.string().max(128).nullable().optional(),
  lastOpenedSceneId: z.string().max(128).nullable().optional(),
  qualityTier: z.enum(['preview_1k', 'production_2k']).optional(),
  imageThinkingLevel: z.enum(['auto', 'minimal', 'medium', 'high']).optional(),
  textThinkingLevel: z.enum(['auto', 'low', 'medium', 'high']).optional(),
  autoCalibrateOnGenerate: z.boolean().optional(),
  csdScoringEnabled: z.boolean().optional(),
})

export type TestConnectionResult =
  | {
      ok: true
      model: string
      reply: string
      latencyMs: number
      egressLabel: string
    }
  | {
      ok: false
      model?: string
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
  ) => Promise<{ ok: boolean; model?: string; reply: string; latencyMs: number; egressLabel: string }>
  getStudioConfig?: () => StudioWorkspaceConfig
  updateStudioConfig?: (patch: Partial<StudioWorkspaceConfig>) => StudioWorkspaceConfig
  getCsdModelStatus?: () => CsdModelStatus
  triggerCsdModelDownload?: () => CsdModelStatus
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
  const readCsdStatus = deps.getCsdModelStatus ?? getCsdModelStatus
  const startCsdDownload = deps.triggerCsdModelDownload ?? triggerCsdModelDownload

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
          mapRouterError(new Error(message))
        }
      }),

    testConnection: publicProcedure
      .input(testConnectionInputSchema)
      .mutation(async ({ input }): Promise<TestConnectionResult> => {
        const rawKey = input?.apiKey
        const proxyUrl = input?.proxyUrl
        const keyToTest = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : readApiKey()
        const settings = readModelSettings()
        const targetModel = input?.textModel ?? settings.textModel
        try {
          const result = await runConnectionTest(keyToTest, targetModel, proxyUrl)
          return {
            ok: true,
            model: result.model || targetModel,
            reply: result.reply,
            latencyMs: result.latencyMs,
            egressLabel: result.egressLabel,
          }
        } catch (err) {
          const safeError = scrubErrorText(formatGeminiError(err, proxyUrl), keyToTest)
          console.error(
            `[PixelForge tRPC] !! system.testConnection failed (model=${targetModel}): ${safeError}`
          )
          return { ok: false, model: targetModel, error: safeError }
        }
      }),

    getStudioConfig: publicProcedure.query((): StudioWorkspaceConfig => readStudioConfig()),

    updateStudioConfig: publicProcedure
      .input(updateStudioConfigInputSchema)
      .mutation(({ input }): StudioWorkspaceConfig => {
        try {
          const current = readStudioConfig()
          const { defaultSyncExport, ...rest } = input
          return patchStudioConfig({
            ...rest,
            ...(defaultSyncExport !== undefined
              ? {
                  defaultSyncExport: {
                    ...current.defaultSyncExport,
                    ...defaultSyncExport,
                  },
                }
              : {}),
          })
        } catch (err) {
          mapRouterError(err)
        }
      }),

    csdStatus: publicProcedure.query((): CsdModelStatus => readCsdStatus()),

    downloadCsdModel: publicProcedure.mutation((): CsdModelStatus => startCsdDownload()),
  })
}

export const systemRouter = createSystemRouter()
