/**
 * Background job kind definitions for Global Bundle Hub AI operations:
 * - `bundle.upscale` (lock: `<kind>:<id>/<slot>`)
 *   Registry-driven source image read -> strict L-024 validation (8K requires >=1200px long edge,
 *   pixel-art locked to $0 integer nearest-neighbor) -> `bundleDirector.upscaleImageWithNanoBanana3`
 *   via `callGemini(background: true)` (with $0 interactionId resume & remote `interactions.cancel`)
 *   -> registry commit into the target slot's `versionStore` preserving `chromaSource`.
 * - `bundle.audit`   (lock: `bundle:audit`)
 *   Samples balanced cross-workshop assets (or an uploaded contact sheet via `sheetUploadId`),
 *   runs Gemini 4 Vision holistic style cohesion audit, saves immutable contact sheet under
 *   `/api/assets/bundle/audit/v/<vid>/sheet.png?gameId=...`, persists `game.lastBundleAudit`,
 *   and records real `estimatedCostUsd`.
 */

import fs from 'node:fs'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import {
  normalizeStyleCapabilities,
  type AssetRef,
  type AssetUpscaleTargetSize,
  type BundleManifestEntry,
  type BundleWorkshopKind,
  type CrossAssetStyleAudit,
  type GameProject,
  type ModelSettings,
  type StyleCapabilities,
  type StylePack,
} from '../../../shared/types.js'
import {
  commitUpscaledVersion,
  createGameAssetScope,
  listManifest,
  readBundleAuditSheetBuffer,
  resolveForUpscale,
  saveBundleAuditSheet,
  saveBundleUploadedSheet,
  type AssetScopeContext,
} from '../../assets/registry.js'
import { resolveModelSettings } from '../../config.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  assertUpscaleResolutionAllowed,
  auditCrossAssetBundle,
  upscaleImageWithNanoBanana3,
  type BundleAuditSampleAsset,
} from '../../services/bundleDirector.js'
import { toDataUrl } from '../../services/geminiClient.js'
import type { StylePackGenerationContext } from '../../services/spriteGenerator.js'
import { decodeDataUrl } from '../../storage/fsUtils.js'
import {
  findGamesReferencingStylePack,
  loadGameProject,
  updateGameProject,
} from '../../storage/gameProjectStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../../storage/stylePackStore.js'
import { createAbortError } from '../jobContext.js'
import { defineJobKind, jobEngine, type JobEngine } from '../jobEngine.js'

const bundleWorkshopKindSchema = z.enum(['character', 'modular', 'scene', 'prop', 'ui'])
const assetRefSchema = z.object({
  kind: bundleWorkshopKindSchema,
  id: z.string().trim().min(1, '缺少资产 ID。').max(64),
  slot: z.string().trim().min(1).max(96).optional(),
})
const upscaleTargetSchema = z.enum(['2K', '4K', '8K', 'pixel_2x', 'pixel_4x'])
const imageSizeSchema = z.enum(['1K', '2K', '4K'])

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: imageSizeSchema.optional(),
    batchImageSize: imageSizeSchema.optional(),
  })
  .optional()

export interface ResolvedBundleJobGameContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  assetScope: AssetScopeContext
  updateLastBundleAudit: (audit: CrossAssetStyleAudit) => void
}

export interface BundleJobServices {
  upscaleImageWithNanoBanana3: typeof upscaleImageWithNanoBanana3
  auditCrossAssetBundle: typeof auditCrossAssetBundle
}

export interface BundleJobsDeps {
  resolveGameContext?: (gameId: string) => ResolvedBundleJobGameContext
  uploadOptions?: UploadStorageOptions
  gamesRootDir?: string
  services?: Partial<BundleJobServices>
}

const DEFAULT_SERVICES: BundleJobServices = {
  upscaleImageWithNanoBanana3,
  auditCrossAssetBundle,
}

function defaultResolveGameContext(
  gameId: string,
  gamesRootDir?: string
): ResolvedBundleJobGameContext {
  const game = loadGameProject(gameId)
  if (!game) {
    throw new Error(`游戏项目 "${gameId}" 不存在。`)
  }
  const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
  if (!stylePack) {
    throw new Error(`游戏项目「${game.name}」绑定的风格包 "${game.stylePackId}" 缺失。`)
  }
  const capabilities = normalizeStyleCapabilities(
    stylePack.fusion.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const anchorDataUrl = readStyleAnchorDataUrl(stylePack.id, 'neutral_char')
  return {
    gameId: game.id,
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    assetScope: createGameAssetScope(game.id, gamesRootDir),
    updateLastBundleAudit: (audit) => {
      updateGameProject(game.id, { lastBundleAudit: audit })
    },
  }
}

function requireGameScope(scope: JobScope): string {
  if (scope.kind !== 'game' || !scope.gameId) {
    throw new Error('整包任务必须在具体游戏项目作用域内运行。')
  }
  return scope.gameId
}

function isResumedInteraction(
  prevId: string | undefined,
  returnedId: string | undefined
): boolean {
  return Boolean(prevId && returnedId && prevId === returnedId)
}

function consumeUploadBuffer(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): Buffer {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到上传拼图文件 "${uploadId}"，请重新上传后再试。`)
  }
  const buffer = fs.readFileSync(filePath)
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup races
  }
  return buffer
}

function selectBalancedAuditSamples(
  items: readonly BundleManifestEntry[],
  sampleRefs?: readonly AssetRef[]
): BundleManifestEntry[] {
  if (sampleRefs && sampleRefs.length > 0) {
    const out: BundleManifestEntry[] = []
    const seen = new Set<string>()
    for (const ref of sampleRefs) {
      const matched = items.find(
        (item) =>
          item.ref.kind === ref.kind &&
          item.ref.id === ref.id &&
          (!ref.slot || item.ref.slot === ref.slot)
      )
      if (matched && !seen.has(matched.key)) {
        seen.add(matched.key)
        out.push(matched)
        if (out.length >= 15) break
      }
    }
    return out
  }

  const buckets: readonly BundleWorkshopKind[] = ['character', 'scene', 'modular', 'prop', 'ui']
  const ordered: BundleManifestEntry[] = []
  const seen = new Set<string>()
  let round = 0
  while (ordered.length < 15 && round < 10) {
    let addedInRound = false
    for (const workshop of buckets) {
      const list = items.filter((item) => item.workshop === workshop)
      if (round < list.length) {
        const candidate = list[round]
        if (!seen.has(candidate.key)) {
          seen.add(candidate.key)
          ordered.push(candidate)
          addedInRound = true
          if (ordered.length >= 15) break
        }
      }
    }
    if (!addedInRound) break
    round++
  }
  return ordered
}

// ============================================================================
// Factory for Bundle Job Kinds
// ============================================================================

export function createBundleJobKinds(deps: BundleJobsDeps = {}) {
  const resolveGame =
    deps.resolveGameContext ??
    ((gameId: string) => defaultResolveGameContext(gameId, deps.gamesRootDir))
  const uploadOptions = deps.uploadOptions
  const svc: BundleJobServices = { ...DEFAULT_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. bundle.upscale (lock aligned with workshop hierarchy)
  // --------------------------------------------------------------------------
  function buildUpscaleLockPath(ref: AssetRef & { slot?: string }, subKind?: string): string {
    const slot = ref.slot?.trim() || ''
    if (ref.kind === 'modular') {
      const prefix = subKind ? `modular:${subKind}:${ref.id}` : `modular:${ref.id}`
      return slot ? `${prefix}/${slot}` : prefix
    }
    if (ref.kind === 'scene') {
      if (slot.startsWith('object:')) {
        return `scene:${ref.id}/objects/${slot.slice('object:'.length)}`
      }
      if (slot.startsWith('layer:')) {
        return `scene:${ref.id}/layers/${slot.slice('layer:'.length)}`
      }
      return slot ? `scene:${ref.id}/${slot}` : `scene:${ref.id}`
    }
    if (ref.kind === 'prop') {
      if (slot.startsWith('variant:')) {
        return `prop:${ref.id}/variants/${slot.slice('variant:'.length)}`
      }
      return slot ? `prop:${ref.id}/${slot}` : `prop:${ref.id}`
    }
    if (ref.kind === 'character') {
      if (slot.startsWith('anchor:')) {
        return `character:${ref.id}/anchors/${slot.slice('anchor:'.length)}`
      }
      if (slot.startsWith('variant:')) {
        return `character:${ref.id}/variants/${slot.slice('variant:'.length)}`
      }
      return slot ? `character:${ref.id}/${slot}` : `character:${ref.id}`
    }
    return slot ? `${ref.kind}:${ref.id}/${slot}` : `${ref.kind}:${ref.id}`
  }

  const upscaleInputSchema = z.object({
    ref: assetRefSchema,
    targetResolution: upscaleTargetSchema,
    sourceVersionId: z.string().trim().min(1).max(128).optional(),
    models: modelSettingsOverrideSchema,
  })

  type UpscalePrepared = {
    ref: AssetRef & { slot: string }
    subKind?: string
    lockPath: string
    name: string
    targetResolution: AssetUpscaleTargetSize
    sourceVersionId: string
    isPixelStyle: boolean
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const upscaleJob = defineJobKind<z.infer<typeof upscaleInputSchema>, UpscalePrepared>({
    kind: 'bundle.upscale',
    step: 'audit',
    input: upscaleInputSchema,
    locks: (input) => [input.lockPath || buildUpscaleLockPath(input.ref, input.subKind)],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const isPixelRoute = ctx.capabilities.upscaleMode === 'pixel_nearest'
      const targetResolution = input.targetResolution

      if (isPixelRoute && targetResolution !== 'pixel_2x' && targetResolution !== 'pixel_4x') {
        throw new Error(
          '当前项目风格为像素艺术路线：禁止使用 AI 2K/4K/8K 超分，请使用本地 2× / 4× 整数倍无损放大（$0）。'
        )
      }
      if (!isPixelRoute && (targetResolution === 'pixel_2x' || targetResolution === 'pixel_4x')) {
        throw new Error('当前项目风格为高清 2D 路线，请使用 AI 2K / 4K / 8K 超分。')
      }

      const source = resolveForUpscale(ctx.assetScope, input.ref, input.sourceVersionId)

      // Strict L-024 validation before starting job (8K requires >=1200px long edge)
      assertUpscaleResolutionAllowed({
        width: source.width,
        height: source.height,
        targetSize: targetResolution,
        isPixelStyle: isPixelRoute,
      })

      const targetLabel =
        targetResolution === 'pixel_4x'
          ? '像素 4× 无损放大'
          : targetResolution === 'pixel_2x'
            ? '像素 2× 无损放大'
            : `${targetResolution} 超分`

      const lockPath = buildUpscaleLockPath(source.ref, source.subKind)

      const prepared: UpscalePrepared = {
        ref: source.ref,
        ...(source.subKind ? { subKind: source.subKind } : {}),
        lockPath,
        name: source.name,
        targetResolution,
        sourceVersionId: source.versionId,
        isPixelStyle: isPixelRoute,
        models: input.models,
      }

      return {
        title: `资产超分「${source.name}」(${targetLabel})`,
        target: {
          workshop: 'bundle',
          assetId: source.ref.id,
          slot: source.ref.slot,
          step: 'audit',
          href: `/g/${encodeURIComponent(gameId)}/bundle/audit`,
        },
        input: prepared,
        locks: [lockPath],
        items: [
          {
            key: 'upscale',
            label: `${source.name} · ${targetLabel}`,
            cancellable: !isPixelRoute,
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const callLabel = `upscale-${input.targetResolution.toLowerCase()}`

      await helpers.runItem('upscale', async (itemCtx) => {
        itemCtx.setProgress(
          input.isPixelStyle
            ? `正在执行本地 ${input.targetResolution === 'pixel_4x' ? '4×' : '2×'} 像素整数放大…`
            : `正在调用 Nano Banana 3 原生超分至 ${input.targetResolution}…`
        )

        const source = resolveForUpscale(ctx.assetScope, input.ref, input.sourceVersionId)
        assertUpscaleResolutionAllowed({
          width: source.width,
          height: source.height,
          targetSize: input.targetResolution,
          isPixelStyle: input.isPixelStyle,
        })

        const sourceDataUrl = toDataUrl(source.buffer.toString('base64'), source.mimeType)
        const prevInteractionId = itemCtx.getRecordedInteraction(callLabel)

        const upscaled = await svc.upscaleImageWithNanoBanana3({
          imageDataUrl: sourceDataUrl,
          targetSize: input.targetResolution,
          isPixelStyle: input.isPixelStyle,
          signal: itemCtx.signal,
          callLabel,
          models: input.models as Partial<ModelSettings> | undefined,
        })

        if (itemCtx.signal.aborted) {
          throw createAbortError(itemCtx.signal)
        }

        const resumed = isResumedInteraction(prevInteractionId, upscaled.interactionId)
        itemCtx.addCost(resumed ? 0 : upscaled.estimatedCostUsd)

        const versionLabel =
          upscaled.mode === 'pixel_nearest'
            ? `像素整数倍无损放大 (${input.targetResolution === 'pixel_4x' ? '4×' : '2×'})`
            : `Nano Banana 3 原生超分 (${input.targetResolution})`

        const committed = commitUpscaledVersion(ctx.assetScope, input.ref, upscaled.pngBuffer, {
          label: versionLabel,
          targetSize: input.targetResolution,
          mode: upscaled.mode,
          jobId: helpers.job.id,
          interactionId: upscaled.interactionId,
          fallbackChroma: source.chromaSource,
        })
        itemCtx.setVersionId(committed.versionId)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 2. bundle.audit (`bundle:audit`)
  // --------------------------------------------------------------------------
  const auditInputSchema = z.object({
    sheetUploadId: z.string().trim().min(1).max(128).nullable().optional(),
    sampleRefs: z.array(assetRefSchema).max(15).optional(),
    pinnedSheetVersionId: z.string().trim().min(1).max(128).nullable().optional(),
    models: modelSettingsOverrideSchema,
  })

  type PinnedAuditSample = {
    ref: AssetRef & { slot: string }
    versionId: string | null
    workshop: BundleWorkshopKind
    name: string
    categoryLabel: string
    width: number
    height: number
  }

  type AuditPrepared = {
    pinnedSheetVersionId: string | null
    samples: PinnedAuditSample[]
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const auditJob = defineJobKind<z.infer<typeof auditInputSchema>, AuditPrepared>({
    kind: 'bundle.audit',
    step: 'audit',
    input: auditInputSchema,
    locks: () => ['bundle:audit'],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)

      const sheetUploadId = input.sheetUploadId ?? null
      if (sheetUploadId) {
        const filePath = resolveUploadFilePath(scope, sheetUploadId, uploadOptions)
        if (!fs.existsSync(filePath)) {
          throw new Error(`未找到上传拼图文件 "${sheetUploadId}"，请重新上传。`)
        }
      }

      const initialPinnedSheetVersionId: string | null = input.pinnedSheetVersionId ?? null
      const manifest = listManifest(ctx.assetScope)
      const selected = selectBalancedAuditSamples(manifest.items, input.sampleRefs)

      if (!sheetUploadId && !initialPinnedSheetVersionId && selected.length === 0) {
        throw new Error('当前游戏项目暂无可巡检的本地资产，请先在任意工坊生成资产。')
      }

      const samples: PinnedAuditSample[] = selected.map((item) => ({
        ref: item.ref,
        versionId: item.activeVersionId,
        workshop: item.workshop,
        name: item.name,
        categoryLabel: item.categoryLabel,
        width: item.width,
        height: item.height,
      }))

      const prepared: AuditPrepared = {
        pinnedSheetVersionId: initialPinnedSheetVersionId,
        samples,
        models: input.models,
      }

      return {
        title: `跨资产整包风格体检「${ctx.game.name}」`,
        target: {
          workshop: 'bundle',
          step: 'audit',
          href: `/g/${encodeURIComponent(gameId)}/bundle/audit`,
        },
        input: prepared,
        locks: ['bundle:audit'],
        items: [
          {
            key: 'audit',
            label:
              sheetUploadId || initialPinnedSheetVersionId
                ? '跨品类风格体检（自定义拼图）'
                : `跨品类风格体检（${samples.length} 项资产）`,
            cancellable: false,
          },
        ],
        commit: sheetUploadId
          ? () => {
              const uploadedBuf = consumeUploadBuffer(scope, sheetUploadId, uploadOptions)
              const savedUpload = saveBundleUploadedSheet(ctx.assetScope, uploadedBuf, {
                label: '整包体检上传拼图',
              })
              return {
                input: {
                  ...prepared,
                  pinnedSheetVersionId: savedUpload.versionId,
                },
              }
            }
          : undefined,
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

      await helpers.runItem('audit', async (itemCtx) => {
        itemCtx.setProgress('正在汇总 5 大工坊资产并执行跨品类视觉一致性体检…')

        let uploadedSheetBuffer: Buffer | null = null
        if (input.pinnedSheetVersionId) {
          const read = readBundleAuditSheetBuffer(ctx.assetScope, input.pinnedSheetVersionId)
          if (!read) {
            throw new Error('上传的整包体检拼图已丢失，请重新上传后再试。')
          }
          uploadedSheetBuffer = read.buffer
        }

        const assetsWithBuffers: BundleAuditSampleAsset[] = []
        for (const sample of input.samples) {
          try {
            const resolved = resolveForUpscale(ctx.assetScope, sample.ref, sample.versionId)
            assetsWithBuffers.push({
              ref: sample.ref,
              workshop: sample.workshop,
              name: sample.name,
              categoryLabel: sample.categoryLabel,
              width: resolved.width,
              height: resolved.height,
              pngBuffer: resolved.buffer,
            })
          } catch {
            // Skip assets deleted while the job was queued
          }
        }

        if (!uploadedSheetBuffer && assetsWithBuffers.length === 0) {
          throw new Error('未能读取到可巡检的 PNG 资产文件。')
        }

        const styleAnchorBuffer = ctx.styleContext.anchorDataUrl
          ? decodeDataUrl(ctx.styleContext.anchorDataUrl)
          : null

        const { audit, sheetBuffer, estimatedCostUsd } = await svc.auditCrossAssetBundle({
          stylePack: ctx.stylePack,
          styleAnchorBuffer,
          assets: assetsWithBuffers,
          sheetBuffer: uploadedSheetBuffer,
          settings,
          signal: itemCtx.signal,
          callLabel: 'bundle-audit',
        })

        if (itemCtx.signal.aborted) {
          throw createAbortError(itemCtx.signal)
        }

        itemCtx.addCost(estimatedCostUsd)

        const savedSheet = saveBundleAuditSheet(ctx.assetScope, sheetBuffer, {
          label: '跨资产风格体检总览图',
          jobId: helpers.job.id,
        })
        const { contactSheetDataUrl: _omitDataUrl, ...restAudit } = audit
        const persistedAudit: CrossAssetStyleAudit = {
          ...restAudit,
          contactSheetUrl: savedSheet.url,
        }
        ctx.updateLastBundleAudit(persistedAudit)
        itemCtx.setVersionId(savedSheet.versionId)
      })
    },
  })

  return {
    upscale: upscaleJob,
    audit: auditJob,
  }
}

export type BundleJobKinds = ReturnType<typeof createBundleJobKinds>

export function registerBundleJobKinds(
  engine: JobEngine,
  deps: BundleJobsDeps = {}
): BundleJobKinds {
  const kinds = createBundleJobKinds(deps)
  engine.register(kinds.upscale)
  engine.register(kinds.audit)
  return kinds
}

export const bundleJobKinds = registerBundleJobKinds(jobEngine)
