/**
 * Background job kind definitions for all 10 Character Workshop AI operations:
 * - `character.bible`
 * - `character.master`
 * - `character.editMaster`
 * - `character.auditMaster`
 * - `character.anchors`
 * - `character.editAnchor`
 * - `character.actions`
 * - `character.calibrate`
 * - `character.qa`
 * - `character.variant`
 *
 * Every job enforces `assertStepReady` gating, hierarchical path locking,
 * per-item `callLabel` persistence for `$0` resume via `interactionId`,
 * `narrowToItems` partial-failure retry, and incremental version persistence.
 */

import fs from 'node:fs'
import { PNG } from 'pngjs'
import { z } from 'zod'
import {
  actionDirSlot,
  anchorSlot,
  isDirection8,
  masterSlot,
  type CharacterActionChoreography,
  type CharacterView,
} from '../../../shared/character.js'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, CHARACTER_STEPS, MOTION_STEPS } from '../../../shared/pipelines.js'
import {
  composeSpriteSheet,
  mirrorHorizontal,
  pickActionPeakFrameIndexFromBuffers,
  pickCalibrationBaselineFrameIndex,
  sliceGridBuffer,
  type PixelBuffer,
} from '../../../shared/pixelCore.js'
import {
  ACTION_LABELS_ZH,
  CANONICAL_5,
  DIRECTIONS_8,
  isCombatVfxAction,
  MIRROR_SOURCE,
  type ActionType,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type GameProject,
  type ModelSettings,
  type SpriteCalibrationAnchor,
  type StyleCapabilities,
  type StylePack,
  type ActionEngineMode,
} from '../../../shared/types.js'
import { estimateTextCostUsd, resolveModelSettings } from '../../config.js'
import type { UploadStorageOptions } from '../../storage/fsUtils.js'
import {
  characterPortraitKindSchema,
  direction8Schema,
  idSchema,
  modelSettingsOverrideSchema,
  optionalUploadIdSchema,
  optionalVersionIdSchema,
} from '../../schemas/common.js'
import {
  auditMasterEntry,
  buildCharacterBible,
  evaluateSpriteSheetQA,
  pickSafestChromaKeyFromPng,
  syncBibleFromBackImage,
  syncBibleFromMasterImage,
} from '../../services/characterDirector.js'
import { formatGeminiError, toDataUrl } from '../../services/geminiClient.js'
import { getMotionEntry } from '../../services/motionLibrary.js'
import { calibrateSpritesWithGemini } from '../../services/spriteCalibrator.js'
import {
  editMaster,
  editSingleDirectionAnchor,
  generateActionStrip,
  generateCharacterExpressionVariant,
  generateCharacterPaletteSwap,
  generateCharacterPortrait,
  generateMaster,
  generateSingleDirectionAnchor,
  planAnchorWaves,
  type StylePackGenerationContext,
} from '../../services/spriteGenerator.js'
import { readStyleAnchorDataUrl } from '../../storage/stylePackStore.js'
import { normalizeHeroAttackKeyframePngBuffer } from '../../services/videoActionPipeline.js'
import type { CharacterStore } from '../../storage/characterStore.js'
import { decodeDataUrl as dataUrlToBuffer } from '../../storage/fsUtils.js'
import { getStudioConfig } from '../../storage/gameProjectStore.js'
import { lockCharacterConfigToStylePack } from '../../trpc/gameContext.js'
import { isAbortError } from '../jobContext.js'
import {
  defineJobKind,
  jobEngine,
  type JobEngine,
} from '../jobEngine.js'
import {
  isResumedInteraction,
  readUploadAsDataUrl,
  readVersionOrActiveImageDataUrl,
  requireGameScope as requireScopedGameId,
  resolveBaseGameJobContext,
} from '../jobHelpers.js'

export { lockCharacterConfigToStylePack }

const characterIdSchema = idSchema('角色 ID')

export interface ResolvedCharacterJobGameContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  portraitAnchorDataUrl?: string | null
  characterStore: CharacterStore
}

export interface CharacterJobServices {
  buildCharacterBible: typeof buildCharacterBible
  syncBibleFromMasterImage: typeof syncBibleFromMasterImage
  syncBibleFromBackImage: typeof syncBibleFromBackImage
  auditMasterEntry: typeof auditMasterEntry
  evaluateSpriteSheetQA: typeof evaluateSpriteSheetQA
  generateMaster: typeof generateMaster
  generateCharacterPortrait: typeof generateCharacterPortrait
  editMaster: typeof editMaster
  generateSingleDirectionAnchor: typeof generateSingleDirectionAnchor
  editSingleDirectionAnchor: typeof editSingleDirectionAnchor
  generateActionStrip: typeof generateActionStrip
  generateCharacterExpressionVariant: typeof generateCharacterExpressionVariant
  generateCharacterPaletteSwap: typeof generateCharacterPaletteSwap
  calibrateSpritesWithGemini: typeof calibrateSpritesWithGemini
}

export interface CharacterJobsDeps {
  resolveGameContext?: (gameId: string) => ResolvedCharacterJobGameContext
  uploadOptions?: UploadStorageOptions
  getAutoCalibrate?: () => boolean
  services?: Partial<CharacterJobServices>
}

const DEFAULT_SERVICES: CharacterJobServices = {
  buildCharacterBible,
  syncBibleFromMasterImage,
  syncBibleFromBackImage,
  auditMasterEntry,
  evaluateSpriteSheetQA,
  generateMaster,
  generateCharacterPortrait,
  editMaster,
  generateSingleDirectionAnchor,
  editSingleDirectionAnchor,
  generateActionStrip,
  generateCharacterExpressionVariant,
  generateCharacterPaletteSwap,
  calibrateSpritesWithGemini,
}

function defaultResolveGameContext(gameId: string): ResolvedCharacterJobGameContext {
  const base = resolveBaseGameJobContext(gameId)
  // On pixel-game + HD-portrait dual route, never fall back to a pixel-art `neutral_char` sprite
  // as the portrait style anchor, or it would directly fight the HD illustration route.
  const isHdPortraitDualRoute =
    base.stylePack.techSpecs.artRoute === 'pixel' &&
    base.stylePack.techSpecs.portraitRoute === 'hd_illustration'
  const portraitAnchorDataUrl =
    readStyleAnchorDataUrl(base.stylePack.id, 'portrait') ??
    (isHdPortraitDualRoute ? null : (base.styleContext.anchorDataUrl ?? null))
  return {
    gameId: base.gameId,
    game: base.game,
    stylePack: base.stylePack,
    capabilities: base.capabilities,
    styleContext: base.styleContext,
    portraitAnchorDataUrl,
    characterStore: base.stores.characters,
  }
}

const requireGameScope = (scope: JobScope): string => requireScopedGameId(scope, '角色任务')

function pngBufferToPixelBuffer(pngBuf: Buffer): PixelBuffer {
  const png = PNG.sync.read(pngBuf)
  return {
    width: png.width,
    height: png.height,
    data: new Uint8ClampedArray(png.data),
  }
}

function pixelBufferToPngBuffer(buf: PixelBuffer): Buffer {
  const png = new PNG({ width: buf.width, height: buf.height })
  png.data.set(buf.data)
  return PNG.sync.write(png)
}

function readCharacterVersionImageDataUrl(
  store: CharacterStore,
  characterId: string,
  versionId: string | null | undefined,
  fallbackSlot: Parameters<CharacterStore['resolveActiveFile']>[1],
  fileKey = 'image'
): { dataUrl: string; buffer: Buffer; versionId: string } | null {
  return readVersionOrActiveImageDataUrl(store, characterId, versionId, fallbackSlot, { fileKey })
}

function requireCharacterView(store: CharacterStore, characterId: string): CharacterView {
  const view = store.getView(characterId)
  if (!view) {
    throw new Error(`角色 "${characterId}" 不存在。`)
  }
  return view
}

function resolveActionLabelZh(actionType: ActionType): string {
  const motionEntry = getMotionEntry(actionType)
  if (motionEntry?.meta.labelZh) return motionEntry.meta.labelZh
  const builtIn = ACTION_LABELS_ZH[actionType]
  return builtIn ? builtIn.split(' ')[0] : actionType
}

function resolveActionEngine(config: CharacterConfig, actionType: ActionType): ActionEngineMode {
  if (config.actionEngine === 'nb3_mocap_strip') return 'nb3_mocap_strip'
  if (config.actionFrameCount === 8 || config.actionEngine === 'video_omni' || actionType !== 'walk') {
    return 'video_omni'
  }
  return config.actionEngine || 'keyframe_image'
}

function composeServerActionQaSheet(params: {
  store: CharacterStore
  characterId: string
  actionType: ActionType
  directionMode: CharacterConfig['directionMode']
}): Buffer | null {
  const { store, characterId, actionType, directionMode } = params
  const framesByDir: Partial<Record<Direction8, PixelBuffer[]>> = {}
  let sampleFrameCount = 0
  let sampleW = 0
  let sampleH = 0

  for (const dir of DIRECTIONS_8) {
    const active = store.readActiveFileBuffer(characterId, actionDirSlot(actionType, dir), 'strip')
    if (!active) continue
    const cols = active.entry.meta.cols ?? 4
    const rows = active.entry.meta.rows ?? 1
    const frameCount = active.entry.meta.frameCount ?? cols
    const buf = pngBufferToPixelBuffer(active.buffer)
    const frames = sliceGridBuffer(buf, cols, rows).slice(0, frameCount)
    if (frames.length > 0) {
      framesByDir[dir] = frames
      if (!sampleFrameCount) {
        sampleFrameCount = frames.length
        sampleW = frames[0].width
        sampleH = frames[0].height
      }
    }
  }

  if (sampleFrameCount === 0 || sampleW === 0 || sampleH === 0) {
    return null
  }

  if (directionMode === 'mirror_5') {
    for (const [mirrorDir, srcDir] of Object.entries(MIRROR_SOURCE) as [Direction8, Direction8][]) {
      if (!framesByDir[mirrorDir] && framesByDir[srcDir]) {
        framesByDir[mirrorDir] = framesByDir[srcDir]!.map(mirrorHorizontal)
      }
    }
  }

  const fallbackRow = Object.values(framesByDir).find((r) => r && r.length > 0)!
  const rows: PixelBuffer[][] = DIRECTIONS_8.map((dir) => {
    const row = framesByDir[dir] ?? fallbackRow
    if (row.length === sampleFrameCount) return row
    return Array.from({ length: sampleFrameCount }, (_, i) => row[i % row.length])
  })

  const sheetBuf = composeSpriteSheet(rows)
  return pixelBufferToPngBuffer(sheetBuf)
}

// ============================================================================
// Factory for All 10 Character Job Kinds
// ============================================================================

export const characterBibleInputSchema = z.object({
  characterId: characterIdSchema,
  useActiveMaster: z.boolean().optional(),
  referenceUploadId: optionalUploadIdSchema,
  models: modelSettingsOverrideSchema,
})

export const characterMasterInputSchema = z.object({
  characterId: characterIdSchema,
  referenceUploadId: optionalUploadIdSchema,
  regenerateBible: z.boolean().optional(),
  models: modelSettingsOverrideSchema,
})

export const characterEditMasterInputSchema = z.object({
  characterId: characterIdSchema,
  editInstruction: z.string().trim().min(1, '请填写定妆图修改指令。').max(1000),
  maskUploadId: optionalUploadIdSchema,
  markupUploadId: optionalUploadIdSchema,
  baseVersionId: optionalVersionIdSchema,
  usePreviousInteraction: z.boolean().optional(),
  models: modelSettingsOverrideSchema,
})

export const characterAuditMasterInputSchema = z.object({
  characterId: characterIdSchema,
  masterVersionId: optionalVersionIdSchema,
  skipVisionAudit: z.boolean().optional(),
  models: modelSettingsOverrideSchema,
})

export const characterAnchorsInputSchema = z.object({
  characterId: characterIdSchema,
  directions: z.array(direction8Schema).optional(),
  autoCalibrate: z.boolean().optional(),
  models: modelSettingsOverrideSchema,
})

export const characterEditAnchorInputSchema = z.object({
  characterId: characterIdSchema,
  direction: direction8Schema,
  mode: z.enum(['regenerate', 'edit']).default('edit'),
  editInstruction: z.string().trim().max(1000).optional(),
  maskUploadId: optionalUploadIdSchema,
  markupUploadId: optionalUploadIdSchema,
  baseVersionId: optionalVersionIdSchema,
  models: modelSettingsOverrideSchema,
})

export const characterActionsInputSchema = z.object({
  characterId: characterIdSchema,
  actionType: z.string().trim().min(1, '缺少动作类型。').max(48),
  directions: z.array(direction8Schema).optional(),
  autoCalibrate: z.boolean().optional(),
  models: modelSettingsOverrideSchema,
})

export const characterCalibrateInputSchema = z.object({
  characterId: characterIdSchema,
  scope: z.enum(['master', 'anchors', 'action']),
  actionType: z.string().trim().min(1).max(48).optional(),
  directions: z.array(direction8Schema).optional(),
  overrideManual: z.boolean().optional(),
  models: modelSettingsOverrideSchema,
})

export const characterQaInputSchema = z.object({
  characterId: characterIdSchema,
  actionType: z.string().trim().min(1).max(48).optional(),
  sheetUploadId: optionalUploadIdSchema,
  models: modelSettingsOverrideSchema,
})

export const characterVariantInputSchema = z.object({
  characterId: characterIdSchema,
  kind: z.enum(['expression', 'palette_swap']).default('expression'),
  label: z.string().trim().max(48).optional(),
  prompt: z.string().trim().min(1, '请输入表情差分或阵营换色描述。').max(1000),
  headRatio: z.number().min(0.2).max(0.7).optional(),
  masterVersionId: optionalVersionIdSchema,
  models: modelSettingsOverrideSchema,
})

export const characterPortraitInputSchema = z.object({
  characterId: characterIdSchema,
  portraitId: z.string().trim().min(1).max(48).optional(),
  kind: characterPortraitKindSchema.default('full_body'),
  label: z.string().trim().max(48).optional(),
  prompt: z.string().trim().max(1000).optional(),
  referenceUploadId: optionalUploadIdSchema,
  models: modelSettingsOverrideSchema,
})

export function createCharacterJobKinds(deps: CharacterJobsDeps = {}) {
  const resolveGame = deps.resolveGameContext ?? defaultResolveGameContext
  const uploadOptions = deps.uploadOptions
  const getAutoCalibrate = deps.getAutoCalibrate ?? (() => getStudioConfig().autoCalibrateOnGenerate !== false)
  const svc: CharacterJobServices = { ...DEFAULT_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. character.bible
  // --------------------------------------------------------------------------
  type BiblePrepared = z.infer<typeof characterBibleInputSchema> & {
    masterVersionId?: string
  }

  const bibleJob = defineJobKind<z.infer<typeof characterBibleInputSchema>, BiblePrepared>({
    kind: 'character.bible',
    step: 'design',
    input: characterBibleInputSchema,
    locks: (input) => [`character:${input.characterId}/bible`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(CHARACTER_STEPS, view.progress, 'design')

      const masterVersionId = input.useActiveMaster ? view.master?.versionId : undefined
      if (!view.config.prompt?.trim() && !masterVersionId && !input.referenceUploadId) {
        throw new Error('请先填写角色描述、上传参考图或生成正面定妆图。')
      }

      return {
        title: `生成角色设定：${view.name}`,
        target: { workshop: 'character', assetId: view.id, step: 'design' },
        input: { ...input, masterVersionId },
        items: [{ key: 'bible', label: '生成角色设定' }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('bible', async (itemCtx) => {
        itemCtx.setProgress('正在生成角色设定表…')
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const lockedConfig = lockCharacterConfigToStylePack(record.config, ctx.stylePack)

        const refUrl = readUploadAsDataUrl(helpers.scope, input.referenceUploadId, uploadOptions)
        if (refUrl) {
          lockedConfig.referenceImageDataUrl = refUrl
        }
        const masterImg = input.masterVersionId
          ? readCharacterVersionImageDataUrl(
              ctx.characterStore,
              input.characterId,
              input.masterVersionId,
              masterSlot()
            )
          : null

        const bible = await svc.buildCharacterBible(
          lockedConfig,
          settings,
          masterImg?.dataUrl ?? null,
          ctx.stylePack
        )
        itemCtx.addCost(estimateTextCostUsd())
        if (helpers.isCancelled()) return

        ctx.characterStore.updateBible(input.characterId, bible, {
          chromaHex: bible.recommendedChromaHex,
        })
      })
    },
  })

  // --------------------------------------------------------------------------
  // 2. character.master
  // --------------------------------------------------------------------------
  type MasterPrepared = z.infer<typeof characterMasterInputSchema>

  const masterJob = defineJobKind<z.infer<typeof characterMasterInputSchema>, MasterPrepared>({
    kind: 'character.master',
    step: 'master',
    input: characterMasterInputSchema,
    locks: (input) => [`character:${input.characterId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(CHARACTER_STEPS, view.progress, 'master')

      if (!view.config.prompt?.trim()) {
        throw new Error('请输入角色描述提示词后再生成定妆图。')
      }

      return {
        title: `生成定妆图：${view.name}`,
        target: { workshop: 'character', assetId: view.id, step: 'master' },
        input,
        items: [{ key: 'master', label: '生成正面定妆图' }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('master', async (itemCtx) => {
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const lockedConfig = lockCharacterConfigToStylePack(record.config, ctx.stylePack)
        const refUrl = readUploadAsDataUrl(helpers.scope, input.referenceUploadId, uploadOptions)
        let identityRefRole: 'portrait' | 'upload' | undefined
        if (refUrl) {
          lockedConfig.referenceImageDataUrl = refUrl
          identityRefRole = 'upload'
        } else if (!lockedConfig.referenceImageDataUrl) {
          // Bidirectional identity anchor: if the character already has an approved Portrait,
          // automatically feed it into Master generation so Sprite & Portrait are the exact same person!
          const primaryPortrait = ctx.characterStore.readPrimaryPortraitDataUrl(input.characterId)
          if (primaryPortrait) {
            lockedConfig.referenceImageDataUrl = primaryPortrait.dataUrl
            identityRefRole = 'portrait'
          }
        }

        let initialBible = record.bible
        if (!initialBible || input.regenerateBible) {
          itemCtx.setProgress('正在构思角色设定…')
          initialBible = await svc.buildCharacterBible(lockedConfig, settings, null, ctx.stylePack)
          itemCtx.addCost(estimateTextCostUsd())
          if (helpers.isCancelled()) return
          ctx.characterStore.updateBible(input.characterId, initialBible, {
            chromaHex: initialBible.recommendedChromaHex,
          })
        }

        itemCtx.setProgress(
          identityRefRole === 'portrait'
            ? '正在参考已有立绘生成正面定妆图…'
            : '正在生成正面定妆图…'
        )
        const prevInteractionId = itemCtx.getRecordedInteraction('master-image')
        const master = await svc.generateMaster(
          lockedConfig,
          initialBible,
          settings,
          ctx.styleContext,
          identityRefRole ? { identityRefRole } : undefined
        )
        if (!isResumedInteraction(prevInteractionId, master.interactionId)) {
          itemCtx.addCost(master.estimatedCostUsd)
        }
        if (helpers.isCancelled()) return

        let lockedBible: CharacterBible = master.bible
        try {
          itemCtx.setProgress('正在同步定妆视觉设定…')
          lockedBible = await svc.syncBibleFromMasterImage(
            master.bible,
            master.imageDataUrl,
            settings
          )
          itemCtx.addCost(estimateTextCostUsd())
        } catch (syncErr) {
          if (isAbortError(syncErr) || helpers.isCancelled()) throw syncErr
          console.warn(
            `[characterJobs] syncBibleFromMasterImage skipped (non-fatal): ${formatGeminiError(syncErr)}`
          )
          try {
            const picked = pickSafestChromaKeyFromPng(
              dataUrlToBuffer(master.imageDataUrl),
              master.chromaHex
            ).chromaHex
            lockedBible = { ...master.bible, recommendedChromaHex: picked }
          } catch {
            // Keep existing chroma pick
          }
        }
        if (helpers.isCancelled()) return

        const verifiedChroma = lockedBible.recommendedChromaHex || master.chromaHex
        const pngBuffer = dataUrlToBuffer(master.imageDataUrl)
        const saved = ctx.characterStore.saveMasterVersion(input.characterId, {
          pngBuffer,
          label: `正面定妆 · ${lockedBible.name || record.name}`,
          jobId: helpers.job.id,
          interactionId: master.interactionId,
          bible: lockedBible,
          fallbackChroma: verifiedChroma,
        })
        ctx.characterStore.updateBible(input.characterId, lockedBible, {
          chromaHex: verifiedChroma,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 3. character.editMaster
  // --------------------------------------------------------------------------
  type EditMasterPrepared = z.infer<typeof characterEditMasterInputSchema> & {
    pinnedMasterVersionId: string
  }

  const editMasterJob = defineJobKind<
    z.infer<typeof characterEditMasterInputSchema>,
    EditMasterPrepared
  >({
    kind: 'character.editMaster',
    step: 'master',
    input: characterEditMasterInputSchema,
    locks: (input) => [`character:${input.characterId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(CHARACTER_STEPS, view.progress, 'master')

      const pinnedMasterVersionId = input.baseVersionId || view.master?.versionId
      if (!view.progress.hasMaster || !pinnedMasterVersionId) {
        throw new Error('请先在「人物工坊」完成正面定妆图，再执行定妆微调。')
      }

      return {
        title: `修改定妆图：${view.name}`,
        target: { workshop: 'character', assetId: view.id, step: 'master' },
        input: { ...input, pinnedMasterVersionId },
        items: [{ key: 'edit-master', label: '修改定妆图' }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('edit-master', async (itemCtx) => {
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const baseImg = readCharacterVersionImageDataUrl(
          ctx.characterStore,
          input.characterId,
          input.pinnedMasterVersionId,
          masterSlot()
        )
        if (!baseImg) {
          throw new Error('未找到原始定妆图文件，无法执行修改。')
        }
        const maskDataUrl = readUploadAsDataUrl(helpers.scope, input.maskUploadId, uploadOptions)
        const markupDataUrl = readUploadAsDataUrl(
          helpers.scope,
          input.markupUploadId,
          uploadOptions
        )

        const currentBible: CharacterBible = record.bible ?? {
          name: record.name,
          englishPrompt: record.config.prompt || record.name,
          silhouetteSummary: record.name,
          colorPalette: ['#1E293B', '#E2E8F0', '#38BDF8', '#F59E0B'],
          outfitDetails: record.config.prompt || record.name,
          accessoriesAndWeapons: 'None',
          proportionsNote: `${record.config.spriteSize}px game sprite`,
          isAsymmetrical: false,
          recommendedChromaHex: record.chromaHex,
          negativeConstraints: 'ground shadow, borders, text',
        }

        itemCtx.setProgress('正在修改正面定妆图…')
        const prevInteractionId = itemCtx.getRecordedInteraction('edit-master')
        const result = await svc.editMaster({
          previousInteractionId:
            input.usePreviousInteraction !== false && !maskDataUrl && !markupDataUrl
              ? record.masterInteractionId
              : undefined,
          currentMasterDataUrl: baseImg.dataUrl,
          editInstruction: input.editInstruction,
          bible: currentBible,
          chromaHex: record.chromaHex,
          settings,
          maskDataUrl,
          markupDataUrl,
        })
        if (!isResumedInteraction(prevInteractionId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled()) return

        let lockedBible = currentBible
        try {
          itemCtx.setProgress('正在同步修改后的角色设定…')
          lockedBible = await svc.syncBibleFromMasterImage(
            currentBible,
            result.imageDataUrl,
            settings,
            input.editInstruction
          )
          itemCtx.addCost(estimateTextCostUsd())
        } catch (syncErr) {
          if (isAbortError(syncErr) || helpers.isCancelled()) throw syncErr
          console.warn(
            `[characterJobs] syncBibleFromMasterImage after edit skipped (non-fatal): ${formatGeminiError(syncErr)}`
          )
        }
        if (helpers.isCancelled()) return

        const verifiedChroma = lockedBible.recommendedChromaHex || record.chromaHex
        const saved = ctx.characterStore.saveMasterVersion(input.characterId, {
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          label: `局部修改：${input.editInstruction.slice(0, 20)}`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
          bible: lockedBible,
          fallbackChroma: verifiedChroma,
        })
        ctx.characterStore.updateBible(input.characterId, lockedBible, {
          chromaHex: verifiedChroma,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 4. character.auditMaster
  // --------------------------------------------------------------------------
  type AuditMasterPrepared = z.infer<typeof characterAuditMasterInputSchema> & {
    pinnedMasterVersionId: string
  }

  const auditMasterJob = defineJobKind<
    z.infer<typeof characterAuditMasterInputSchema>,
    AuditMasterPrepared
  >({
    kind: 'character.auditMaster',
    step: 'master',
    input: characterAuditMasterInputSchema,
    locks: (input) => [`character:${input.characterId}/audit`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(CHARACTER_STEPS, view.progress, 'master')

      const pinnedMasterVersionId = input.masterVersionId || view.master?.versionId
      if (!view.progress.hasMaster || !pinnedMasterVersionId) {
        throw new Error('缺少正面定妆图，无法执行入口体检。')
      }

      return {
        title: `定妆图入口体检：${view.name}`,
        target: { workshop: 'character', assetId: view.id, step: 'master' },
        input: { ...input, pinnedMasterVersionId },
        items: [{ key: 'audit', label: '定妆图入口体检' }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('audit', async (itemCtx) => {
        itemCtx.setProgress('正在执行定妆图入口体检…')
        const masterImg = readCharacterVersionImageDataUrl(
          ctx.characterStore,
          input.characterId,
          input.pinnedMasterVersionId,
          masterSlot()
        )
        if (!masterImg) {
          throw new Error('未找到定妆图文件，无法体检。')
        }
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const result = await svc.auditMasterEntry({
          masterImageDataUrl: masterImg.dataUrl,
          bible: record.bible,
          settings,
          skipVisionAudit: Boolean(input.skipVisionAudit),
        })
        itemCtx.addCost(result.estimatedCostUsd)
        if (helpers.isCancelled()) return

        ctx.characterStore.updateMasterEntryAudit(input.characterId, result.report)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 5. character.anchors (Wave 1: N + back sync -> Wave 2: parallel rest)
  // --------------------------------------------------------------------------
  type AnchorsPrepared = {
    characterId: string
    directions: Direction8[]
    pinnedMasterVersionId: string
    autoCalibrate?: boolean
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const anchorsJob = defineJobKind<z.infer<typeof characterAnchorsInputSchema>, AnchorsPrepared>({
    kind: 'character.anchors',
    step: 'anchors',
    input: characterAnchorsInputSchema,
    locks: (input) =>
      input.directions.length === 1
        ? [`character:${input.characterId}/anchors/${input.directions[0]}`]
        : [`character:${input.characterId}/anchors`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(MOTION_STEPS, view.progress, 'anchors')

      const pinnedMasterVersionId = view.master?.versionId
      if (!pinnedMasterVersionId) {
        throw new Error('请先生成正面定妆图，再生成多向锚点。')
      }

      const existingAnchorFlags: Partial<Record<Direction8, string>> = {}
      for (const d of DIRECTIONS_8) {
        if (view.anchors[d]) existingAnchorFlags[d] = view.anchors[d]!.versionId
      }

      const plan = planAnchorWaves({
        directionMode: view.config.directionMode,
        targetDirections: input.directions,
        existingAnchors: existingAnchorFlags,
      })
      const orderedDirs = [...plan.wave1, ...plan.wave2]
      if (orderedDirs.length === 0) {
        throw new Error('当前方向模式下没有可生成的多向锚点方向。')
      }

      return {
        title: `生成多向锚点：${view.name} (${orderedDirs.join('/')})`,
        target: { workshop: 'motion', assetId: view.id, step: 'anchors' },
        input: {
          characterId: input.characterId,
          directions: orderedDirs,
          pinnedMasterVersionId,
          autoCalibrate: input.autoCalibrate,
          models: input.models,
        },
        items: orderedDirs.map((dir) => ({
          key: dir,
          label: `${dir} 方向锚点`,
        })),
      }
    },
    narrowToItems: (input, itemKeys) => {
      const narrowed = itemKeys.filter(isDirection8)
      return {
        ...input,
        directions: narrowed.length > 0 ? narrowed : input.directions,
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
      const lockedConfig = lockCharacterConfigToStylePack(record.config, ctx.stylePack)

      const masterImg = readCharacterVersionImageDataUrl(
        ctx.characterStore,
        input.characterId,
        input.pinnedMasterVersionId,
        masterSlot()
      )
      if (!masterImg) {
        throw new Error('未找到定妆图文件，无法生成多向锚点。')
      }

      let workingBible: CharacterBible = record.bible ?? {
        name: record.name,
        englishPrompt: lockedConfig.prompt || record.name,
        silhouetteSummary: record.name,
        colorPalette: ['#1E293B', '#E2E8F0', '#38BDF8', '#F59E0B'],
        outfitDetails: lockedConfig.prompt || record.name,
        accessoriesAndWeapons: 'None',
        proportionsNote: `${lockedConfig.spriteSize}px game sprite`,
        isAsymmetrical: false,
        recommendedChromaHex: record.chromaHex,
        negativeConstraints: 'ground shadow, borders, text',
      }

      const existingBack = readCharacterVersionImageDataUrl(
        ctx.characterStore,
        input.characterId,
        undefined,
        anchorSlot('N')
      )
      let backAnchorDataUrl: string | null = existingBack?.dataUrl ?? null

      const succeededDirs: Direction8[] = []
      const succeededDataUrls: Partial<Record<Direction8, string>> = {}
      const generatedVersionByDir: Partial<Record<Direction8, string>> = {}

      const scheduledDirs = input.directions.filter((d) => Boolean(helpers.getItem(d)))
      const wave1Dirs = scheduledDirs.filter((d) => d === 'N')
      const wave2Dirs = scheduledDirs.filter((d) => d !== 'N')

      // Wave 1: Generate pure back view (N) first and sync backDesign to CharacterBible
      for (const dir of wave1Dirs) {
        if (helpers.isCancelled()) break
        await helpers.runItem(dir, async (itemCtx) => {
          itemCtx.setProgress('正在生成背面 (N) 锚点…')
          const prevId = itemCtx.getRecordedInteraction('anchor-image')
          const res = await svc.generateSingleDirectionAnchor({
            masterDataUrl: masterImg.dataUrl,
            direction: dir,
            config: lockedConfig,
            bible: workingBible,
            chromaHex: record.chromaHex,
            settings,
            stylePack: ctx.stylePack,
          })
          if (!isResumedInteraction(prevId, res.interactionId)) {
            itemCtx.addCost(res.estimatedCostUsd)
          }
          if (helpers.isCancelled()) return

          const saved = ctx.characterStore.saveAnchorVersion(input.characterId, {
            direction: dir,
            pngBuffer: dataUrlToBuffer(res.imageDataUrl),
            label: `多向锚点 · ${dir}`,
            jobId: helpers.job.id,
            fallbackChroma: record.chromaHex,
          })
          itemCtx.setVersionId(saved.version.id)
          succeededDirs.push(dir)
          succeededDataUrls[dir] = res.imageDataUrl
          generatedVersionByDir[dir] = saved.version.id
          backAnchorDataUrl = res.imageDataUrl

          try {
            itemCtx.setProgress('正在同步背面设定…')
            workingBible = await svc.syncBibleFromBackImage(
              workingBible,
              res.imageDataUrl,
              settings
            )
            itemCtx.addCost(estimateTextCostUsd())
            if (!helpers.isCancelled()) {
              ctx.characterStore.updateBible(input.characterId, workingBible)
            }
          } catch (syncErr) {
            if (isAbortError(syncErr) || helpers.isCancelled()) throw syncErr
            console.warn(
              `[characterJobs] syncBibleFromBackImage skipped (non-fatal): ${formatGeminiError(syncErr)}`
            )
          }
        })
      }

      // Wave 2: Generate remaining directions in parallel passing both Front (S) and Back (N)
      if (wave2Dirs.length > 0 && !helpers.isCancelled()) {
        await Promise.all(
          wave2Dirs.map((dir) =>
            helpers.runItem(dir, async (itemCtx) => {
              itemCtx.setProgress(`正在生成 ${dir} 方向锚点…`)
              const prevId = itemCtx.getRecordedInteraction('anchor-image')
              const res = await svc.generateSingleDirectionAnchor({
                masterDataUrl: masterImg.dataUrl,
                backAnchorDataUrl,
                direction: dir,
                config: lockedConfig,
                bible: workingBible,
                chromaHex: record.chromaHex,
                settings,
                stylePack: ctx.stylePack,
              })
              if (!isResumedInteraction(prevId, res.interactionId)) {
                itemCtx.addCost(res.estimatedCostUsd)
              }
              if (helpers.isCancelled()) return

              const saved = ctx.characterStore.saveAnchorVersion(input.characterId, {
                direction: dir,
                pngBuffer: dataUrlToBuffer(res.imageDataUrl),
                label: `多向锚点 · ${dir}`,
                jobId: helpers.job.id,
                fallbackChroma: record.chromaHex,
              })
              itemCtx.setVersionId(saved.version.id)
              succeededDirs.push(dir)
              succeededDataUrls[dir] = res.imageDataUrl
              generatedVersionByDir[dir] = saved.version.id
            })
          )
        )
      }

      // Create `anchors` batch version referencing all active direction anchors
      if (succeededDirs.length > 0 && !helpers.isCancelled()) {
        const latestView = ctx.characterStore.getView(input.characterId)
        const members: Partial<Record<Direction8, string>> = {}
        for (const d of DIRECTIONS_8) {
          const verId = generatedVersionByDir[d] || latestView?.activeVersions.anchors[d]
          if (verId) members[d] = verId
        }
        // Ensure anchor:S exists in the anchors batch for complete 5/8-dir restoration
        if (!members.S) {
          const savedS = ctx.characterStore.saveAnchorVersion(input.characterId, {
            direction: 'S',
            pngBuffer: masterImg.buffer,
            label: '正面定妆同步 · S',
            jobId: helpers.job.id,
            fallbackChroma: record.chromaHex,
          })
          members.S = savedS.version.id
        }
        const memberCount = Object.keys(members).length
        ctx.characterStore.createAnchorsBatch(input.characterId, {
          members,
          label: `锚点批次 (${memberCount}向)`,
          jobId: helpers.job.id,
        })

        // Optional auto-calibration on succeeded directions only
        const shouldAutoCal = input.autoCalibrate ?? getAutoCalibrate()
        if (shouldAutoCal && !helpers.isCancelled()) {
          const calItems = succeededDirs
            .map((d) => ({ direction: d, imageDataUrl: succeededDataUrls[d] || '' }))
            .filter((it) => Boolean(it.imageDataUrl))
          if (calItems.length > 0) {
            try {
              helpers.reportProgress('正在对新生成锚点执行 AI 自动定标…')
              const calRes = await svc.calibrateSpritesWithGemini(
                {
                  scope: 'anchors',
                  characterName: record.name,
                  silhouetteHint: workingBible.silhouetteSummary,
                  chromaHex: record.chromaHex,
                  items: calItems,
                },
                settings
              )
              if (calRes.estimatedCostUsd > 0) {
                helpers.recordCost(calRes.estimatedCostUsd)
              }
              if (Object.keys(calRes.calibrations).length > 0 && !helpers.isCancelled()) {
                ctx.characterStore.updateRuler(input.characterId, {
                  scope: 'batch',
                  calibrations: { anchors: calRes.calibrations },
                })
              }
            } catch (calErr) {
              if (isAbortError(calErr) || helpers.isCancelled()) throw calErr
              console.warn(
                `[characterJobs] auto-calibrate anchors skipped (non-fatal): ${formatGeminiError(calErr)}`
              )
            }
          }
        }
      }
    },
  })

  // --------------------------------------------------------------------------
  // 6. character.editAnchor
  // --------------------------------------------------------------------------
  type EditAnchorPrepared = z.infer<typeof characterEditAnchorInputSchema> & {
    pinnedMasterVersionId: string
    pinnedAnchorVersionId?: string
  }

  const editAnchorJob = defineJobKind<
    z.infer<typeof characterEditAnchorInputSchema>,
    EditAnchorPrepared
  >({
    kind: 'character.editAnchor',
    step: 'anchors',
    input: characterEditAnchorInputSchema,
    locks: (input) => [`character:${input.characterId}/anchors/${input.direction}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(MOTION_STEPS, view.progress, 'anchors')

      const pinnedMasterVersionId = view.master?.versionId
      if (!pinnedMasterVersionId) {
        throw new Error('请先生成正面定妆图。')
      }

      const isEdit = input.mode === 'edit'
      const pinnedAnchorVersionId = input.baseVersionId || view.anchors[input.direction]?.versionId
      if (isEdit) {
        if (!input.editInstruction?.trim()) {
          throw new Error('请填写单方向锚点的局部微调指令。')
        }
        if (!pinnedAnchorVersionId && input.direction !== 'S') {
          throw new Error(`尚未生成 ${input.direction} 方向锚点，请先重生成该方向。`)
        }
      }

      return {
        title: isEdit
          ? `修改 ${input.direction} 锚点：${view.name}`
          : `重生成 ${input.direction} 锚点：${view.name}`,
        target: {
          workshop: 'motion',
          assetId: view.id,
          step: 'anchors',
          direction: input.direction,
        },
        input: { ...input, pinnedMasterVersionId, pinnedAnchorVersionId },
        items: [
          {
            key: input.direction,
            label: isEdit ? `修改 ${input.direction} 方向锚点` : `重生成 ${input.direction} 方向锚点`,
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem(input.direction, async (itemCtx) => {
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const lockedConfig = lockCharacterConfigToStylePack(record.config, ctx.stylePack)
        const masterImg = readCharacterVersionImageDataUrl(
          ctx.characterStore,
          input.characterId,
          input.pinnedMasterVersionId,
          masterSlot()
        )
        if (!masterImg) throw new Error('未找到正面定妆图文件。')

        const backImg =
          input.direction !== 'S' && input.direction !== 'N'
            ? readCharacterVersionImageDataUrl(
                ctx.characterStore,
                input.characterId,
                undefined,
                anchorSlot('N')
              )
            : null

        const bible: CharacterBible = record.bible ?? {
          name: record.name,
          englishPrompt: lockedConfig.prompt || record.name,
          silhouetteSummary: record.name,
          colorPalette: ['#1E293B', '#E2E8F0', '#38BDF8', '#F59E0B'],
          outfitDetails: lockedConfig.prompt || record.name,
          accessoriesAndWeapons: 'None',
          proportionsNote: `${lockedConfig.spriteSize}px game sprite`,
          isAsymmetrical: false,
          recommendedChromaHex: record.chromaHex,
          negativeConstraints: 'ground shadow, borders, text',
        }

        let outImageDataUrl: string
        if (input.mode === 'edit') {
          itemCtx.setProgress(`正在局部微调 ${input.direction} 方向锚点…`)
          const currentAnchorImg =
            readCharacterVersionImageDataUrl(
              ctx.characterStore,
              input.characterId,
              input.pinnedAnchorVersionId,
              anchorSlot(input.direction)
            ) ?? (input.direction === 'S' ? masterImg : null)
          if (!currentAnchorImg) {
            throw new Error(`未找到 ${input.direction} 方向锚点原图。`)
          }
          const maskDataUrl = readUploadAsDataUrl(helpers.scope, input.maskUploadId, uploadOptions)
          const markupDataUrl = readUploadAsDataUrl(
            helpers.scope,
            input.markupUploadId,
            uploadOptions
          )
          const prevId = itemCtx.getRecordedInteraction('edit-anchor')
          const res = await svc.editSingleDirectionAnchor({
            currentAnchorDataUrl: currentAnchorImg.dataUrl,
            masterDataUrl: masterImg.dataUrl,
            backAnchorDataUrl: backImg?.dataUrl ?? null,
            direction: input.direction,
            editInstruction: input.editInstruction!.trim(),
            config: lockedConfig,
            bible,
            chromaHex: record.chromaHex,
            settings,
            maskDataUrl,
            markupDataUrl,
          })
          if (!isResumedInteraction(prevId, res.interactionId)) {
            itemCtx.addCost(res.estimatedCostUsd)
          }
          outImageDataUrl = res.imageDataUrl
        } else {
          itemCtx.setProgress(`正在重生成 ${input.direction} 方向锚点…`)
          const prevId = itemCtx.getRecordedInteraction('anchor-image')
          const res = await svc.generateSingleDirectionAnchor({
            masterDataUrl: masterImg.dataUrl,
            backAnchorDataUrl: backImg?.dataUrl ?? null,
            direction: input.direction,
            config: lockedConfig,
            bible,
            chromaHex: record.chromaHex,
            settings,
            stylePack: ctx.stylePack,
          })
          if (!isResumedInteraction(prevId, res.interactionId)) {
            itemCtx.addCost(res.estimatedCostUsd)
          }
          outImageDataUrl = res.imageDataUrl
        }

        if (helpers.isCancelled()) return

        const saved = ctx.characterStore.saveAnchorVersion(input.characterId, {
          direction: input.direction,
          pngBuffer: dataUrlToBuffer(outImageDataUrl),
          label:
            input.mode === 'edit'
              ? `微调 ${input.direction}：${(input.editInstruction || '').slice(0, 16)}`
              : `重生成锚点 · ${input.direction}`,
          jobId: helpers.job.id,
          fallbackChroma: record.chromaHex,
        })
        itemCtx.setVersionId(saved.version.id)

        if (input.direction === 'N') {
          try {
            const updatedBible = await svc.syncBibleFromBackImage(
              bible,
              outImageDataUrl,
              settings,
              input.mode === 'edit' ? input.editInstruction : undefined
            )
            itemCtx.addCost(estimateTextCostUsd())
            if (!helpers.isCancelled()) {
              ctx.characterStore.updateBible(input.characterId, updatedBible)
            }
          } catch (syncErr) {
            if (isAbortError(syncErr) || helpers.isCancelled()) throw syncErr
            console.warn(
              `[characterJobs] syncBibleFromBackImage after editAnchor skipped (non-fatal): ${formatGeminiError(syncErr)}`
            )
          }
        }
      })
    },
  })

  // --------------------------------------------------------------------------
  // 7. character.actions (Hero-Direction-First + Server Peak Frame + Auto-Calibrate)
  // --------------------------------------------------------------------------
  type ActionsPrepared = {
    characterId: string
    actionType: ActionType
    directions: Direction8[]
    pinnedMasterVersionId: string
    pinnedAnchorVersionIds: Partial<Record<Direction8, string>>
    heroDirection: Direction8 | null
    autoCalibrate?: boolean
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const actionsJob = defineJobKind<z.infer<typeof characterActionsInputSchema>, ActionsPrepared>({
    kind: 'character.actions',
    step: 'actions',
    input: characterActionsInputSchema,
    locks: (input) =>
      input.directions.length === 1
        ? [`character:${input.characterId}/actions/${input.actionType}/${input.directions[0]}`]
        : [`character:${input.characterId}/actions/${input.actionType}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(MOTION_STEPS, view.progress, 'actions')

      const pinnedMasterVersionId = view.master?.versionId
      if (!pinnedMasterVersionId) {
        throw new Error('请先完成正面定妆与多向锚点，再生成动作序列。')
      }

      const canonicalDirs: Direction8[] =
        view.config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
      const allowedSet = new Set<Direction8>(canonicalDirs)
      const requested =
        Array.isArray(input.directions) && input.directions.length > 0
          ? Array.from(new Set(input.directions.filter((d) => allowedSet.has(d))))
          : canonicalDirs
      if (requested.length === 0) {
        throw new Error('请选择至少一个有效方向进行动作生成。')
      }

      const motionMeta = getMotionEntry(input.actionType)?.meta
      const effectiveEngine = resolveActionEngine(view.config, input.actionType)
      const choreo: CharacterActionChoreography | undefined =
        view.choreography[input.actionType] ??
        (view.config.actionChoreographies?.[input.actionType]
          ? {
              vfxMode:
                view.config.actionChoreographies[input.actionType].vfxMode || 'unified_baked_vfx',
              vfxPrompt: view.config.actionChoreographies[input.actionType].vfxPrompt,
              heroDirection: view.config.actionChoreographies[input.actionType].heroDirection,
              heroPeakFrameIndex:
                view.config.actionChoreographies[input.actionType].heroPeakFrameIndex,
            }
          : undefined)

      const isCombatUnified =
        effectiveEngine === 'video_omni' &&
        isCombatVfxAction(input.actionType, motionMeta) &&
        (choreo?.vfxMode || 'unified_baked_vfx') === 'unified_baked_vfx'

      const existingActionMap = view.actions[input.actionType] || {}
      let heroDirection: Direction8 | null = null
      let orderedDirs = [...requested]

      if (isCombatUnified) {
        const preferredHero: Direction8 =
          choreo?.heroDirection &&
          (Boolean(existingActionMap[choreo.heroDirection]) ||
            requested.includes(choreo.heroDirection))
            ? choreo.heroDirection
            : Boolean(existingActionMap.E) || requested.includes('E')
              ? 'E'
              : (DIRECTIONS_8.find((d) => Boolean(existingActionMap[d])) ?? requested[0])
        heroDirection = preferredHero
        if (requested.includes(preferredHero) && requested.length > 1) {
          orderedDirs = [preferredHero, ...requested.filter((d) => d !== preferredHero)]
        }
      }

      const pinnedAnchorVersionIds: Partial<Record<Direction8, string>> = {}
      for (const d of DIRECTIONS_8) {
        if (view.anchors[d]) {
          pinnedAnchorVersionIds[d] = view.anchors[d]!.versionId
        }
      }

      const actionLabel = resolveActionLabelZh(input.actionType)
      return {
        title: `生成动作「${actionLabel}」：${view.name} (${orderedDirs.join('/')})`,
        target: {
          workshop: 'motion',
          assetId: view.id,
          step: 'actions',
          action: input.actionType,
        },
        input: {
          characterId: input.characterId,
          actionType: input.actionType,
          directions: orderedDirs,
          pinnedMasterVersionId,
          pinnedAnchorVersionIds,
          heroDirection,
          autoCalibrate: input.autoCalibrate,
          models: input.models,
        },
        items: orderedDirs.map((dir) => ({
          key: dir,
          label: `${actionLabel} · ${dir}`,
        })),
      }
    },
    narrowToItems: (input, itemKeys) => {
      const narrowed = itemKeys.filter(isDirection8)
      return {
        ...input,
        directions: narrowed.length > 0 ? narrowed : input.directions,
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
      const lockedConfig = lockCharacterConfigToStylePack(record.config, ctx.stylePack)
      const effectiveEngine = resolveActionEngine(lockedConfig, input.actionType)
      const motionMeta = getMotionEntry(input.actionType)?.meta
      const actionLabel = resolveActionLabelZh(input.actionType)

      const masterImg = readCharacterVersionImageDataUrl(
        ctx.characterStore,
        input.characterId,
        input.pinnedMasterVersionId,
        masterSlot()
      )
      if (!masterImg) {
        throw new Error('未找到正面定妆图文件，无法生成动作序列。')
      }

      const bible: CharacterBible = record.bible ?? {
        name: record.name,
        englishPrompt: lockedConfig.prompt || record.name,
        silhouetteSummary: record.name,
        colorPalette: ['#1E293B', '#E2E8F0', '#38BDF8', '#F59E0B'],
        outfitDetails: lockedConfig.prompt || record.name,
        accessoriesAndWeapons: 'None',
        proportionsNote: `${lockedConfig.spriteSize}px game sprite`,
        isAsymmetrical: false,
        recommendedChromaHex: record.chromaHex,
        negativeConstraints: 'ground shadow, borders, text',
      }

      // Load pinned anchor images for target directions + S/E/N multi-view references
      const anchorDataUrlByDir: Partial<Record<Direction8, string>> = { S: masterImg.dataUrl }
      const dirsToRead = new Set<Direction8>(['S', 'E', 'N', ...input.directions])
      for (const dir of dirsToRead) {
        const loaded = readCharacterVersionImageDataUrl(
          ctx.characterStore,
          input.characterId,
          input.pinnedAnchorVersionIds[dir],
          anchorSlot(dir)
        )
        if (loaded) {
          anchorDataUrlByDir[dir] = loaded.dataUrl
        }
      }

      const referenceAnchors: Partial<Record<Direction8, string>> = {
        S: anchorDataUrlByDir.S || masterImg.dataUrl,
      }
      if (anchorDataUrlByDir.E) referenceAnchors.E = anchorDataUrlByDir.E
      if (anchorDataUrlByDir.N) referenceAnchors.N = anchorDataUrlByDir.N

      const currentChoreo: CharacterActionChoreography = record.choreography[input.actionType] ?? {
        vfxMode:
          record.config.actionChoreographies?.[input.actionType]?.vfxMode || 'unified_baked_vfx',
        vfxPrompt: record.config.actionChoreographies?.[input.actionType]?.vfxPrompt,
        heroDirection:
          record.config.actionChoreographies?.[input.actionType]?.heroDirection ??
          input.heroDirection,
        heroPeakFrameIndex:
          record.config.actionChoreographies?.[input.actionType]?.heroPeakFrameIndex ?? null,
      }

      const isCombatUnified =
        effectiveEngine === 'video_omni' &&
        isCombatVfxAction(input.actionType, motionMeta) &&
        currentChoreo.vfxMode === 'unified_baked_vfx'

      const scheduledDirs = input.directions.filter((d) => Boolean(helpers.getItem(d)))
      const preferredHero = input.heroDirection

      let resolvedHeroDir: Direction8 | null = null
      let resolvedHeroPeakDataUrl: string | null = null
      let stage1HeroDir: Direction8 | null = null

      // Helper: slice strip via shared/pixelCore.ts, pick peak frame, normalize to 512px (L-021),
      // and persist into `record.choreography[actionType]`!
      const extractAndPersistHeroPeak = (
        heroDir: Direction8,
        stripBuf: Buffer,
        cols: number,
        rows: number,
        frameCount: number,
        versionId: string
      ): { peakIdx: number; peakDataUrl: string } | null => {
        const stripPx = pngBufferToPixelBuffer(stripBuf)
        const frames = sliceGridBuffer(stripPx, cols, rows).slice(0, frameCount)
        if (frames.length === 0) return null
        const peakIdx = pickActionPeakFrameIndexFromBuffers(frames, record.chromaHex)
        const peakRawPng = pixelBufferToPngBuffer(frames[peakIdx])
        const peak512Buf = normalizeHeroAttackKeyframePngBuffer(
          toDataUrl(peakRawPng.toString('base64'), 'image/png'),
          record.chromaHex,
          512
        )
        ctx.characterStore.updateChoreography(input.characterId, input.actionType, {
          vfxMode: currentChoreo.vfxMode,
          ...(currentChoreo.vfxPrompt ? { vfxPrompt: currentChoreo.vfxPrompt } : {}),
          heroDirection: heroDir,
          heroPeakFrameIndex: peakIdx,
          heroPeakVersionId: versionId,
          heroPeakPngBuffer: peak512Buf,
        })
        console.log(
          `[characterJobs] Hero peak frame extracted & persisted: action=${input.actionType}, heroDir=${heroDir}, peakIdx=${peakIdx}/${frames.length}, size=512x512, bytes=${peak512Buf.length}, version=${versionId}`
        )
        return {
          peakIdx,
          peakDataUrl: toDataUrl(peak512Buf.toString('base64'), 'image/png'),
        }
      }

      if (isCombatUnified && preferredHero) {
        if (scheduledDirs.includes(preferredHero) && scheduledDirs.length > 1) {
          // Stage 1: run hero direction first, then pass its extracted 512px peak frame to Stage 2
          stage1HeroDir = preferredHero
        } else if (!scheduledDirs.includes(preferredHero)) {
          // Reuse existing hero peak reference (from choreography hero_peak.png or existing active strip)
          if (currentChoreo.heroPeakVersionId && currentChoreo.heroPeakFile) {
            const peakFile = ctx.characterStore.resolveAssetFile(
              input.characterId,
              currentChoreo.heroPeakVersionId,
              currentChoreo.heroPeakFile
            )
            if (peakFile) {
              resolvedHeroDir = preferredHero
              resolvedHeroPeakDataUrl = toDataUrl(
                fs.readFileSync(peakFile.absPath).toString('base64'),
                peakFile.mimeType
              )
            }
          }
          if (!resolvedHeroPeakDataUrl) {
            const existingHero = ctx.characterStore.readActiveFileBuffer(
              input.characterId,
              actionDirSlot(input.actionType, preferredHero),
              'strip'
            )
            if (existingHero) {
              const cols = existingHero.entry.meta.cols ?? lockedConfig.actionFrameCount
              const rows = existingHero.entry.meta.rows ?? 1
              const frameCount = existingHero.entry.meta.frameCount ?? cols
              const frames = sliceGridBuffer(
                pngBufferToPixelBuffer(existingHero.buffer),
                cols,
                rows
              ).slice(0, frameCount)
              if (frames.length > 0) {
                const manualIdx = currentChoreo.heroPeakFrameIndex
                const peakIdx =
                  typeof manualIdx === 'number' && manualIdx >= 0 && manualIdx < frames.length
                    ? manualIdx
                    : pickActionPeakFrameIndexFromBuffers(frames, record.chromaHex)
                const peakRaw = pixelBufferToPngBuffer(frames[peakIdx])
                const peak512 = normalizeHeroAttackKeyframePngBuffer(
                  toDataUrl(peakRaw.toString('base64'), 'image/png'),
                  record.chromaHex,
                  512
                )
                resolvedHeroDir = preferredHero
                resolvedHeroPeakDataUrl = toDataUrl(peak512.toString('base64'), 'image/png')
              }
            }
          }
        }
      }

      interface SucceededStripInfo {
        direction: Direction8
        versionId: string
        stripBuffer: Buffer
        cols: number
        rows: number
        frameCount: number
      }

      const succeededDirs: Direction8[] = []
      const succeededInfoByDir: Partial<Record<Direction8, SucceededStripInfo>> = {}

      const executeDirection = async (
        dir: Direction8,
        heroFrameUrl: string | null,
        heroDir: Direction8 | null
      ): Promise<SucceededStripInfo | null> => {
        const result = await helpers.runItem(dir, async (itemCtx) => {
          const isUsingHeroRef = Boolean(heroFrameUrl && heroDir && heroDir !== dir)
          itemCtx.setProgress(
            isUsingHeroRef
              ? `按 ${heroDir} 峰值帧样板生成 ${actionLabel} (${dir})…`
              : `正在生成 ${actionLabel} (${dir})…`
          )

          const prevCallLabel =
            effectiveEngine === 'nb3_mocap_strip'
              ? 'nb3-mocap-strip'
              : effectiveEngine === 'video_omni'
                ? 'video'
                : lockedConfig.actionFrameCount === 4
                  ? 'kf-step-b'
                  : 'action-strip-6f'
          const prevId = itemCtx.getRecordedInteraction(prevCallLabel)

          const stripRes = await svc.generateActionStrip({
            masterDataUrl: masterImg.dataUrl,
            anchorDataUrl: anchorDataUrlByDir[dir] || masterImg.dataUrl,
            referenceAnchors,
            heroAttackFrameDataUrl: isUsingHeroRef ? heroFrameUrl : null,
            heroAttackDirection: isUsingHeroRef ? heroDir : null,
            actionChoreography: currentChoreo,
            direction: dir,
            actionType: input.actionType,
            config: lockedConfig,
            bible,
            chromaHex: record.chromaHex,
            settings,
            stylePack: ctx.stylePack,
          })

          if (!isResumedInteraction(prevId, stripRes.interactionId)) {
            itemCtx.addCost(stripRes.estimatedCostUsd)
          }
          if (helpers.isCancelled()) return null

          const stripBuffer = dataUrlToBuffer(stripRes.stripDataUrl)
          const videoBuffer = stripRes.videoDataUrl
            ? dataUrlToBuffer(stripRes.videoDataUrl)
            : undefined
          const cm = stripRes.cycleMeta
          const startNorm =
            cm && cm.decodedFrames > 0 ? Number((cm.startIdx / cm.decodedFrames).toFixed(4)) : undefined
          const periodNorm =
            cm && cm.decodedFrames > 0 ? Number((cm.period / cm.decodedFrames).toFixed(4)) : undefined

          const engineTag =
            effectiveEngine === 'nb3_mocap_strip'
              ? 'NB3 动捕'
              : effectiveEngine === 'keyframe_image'
                ? 'AI 静图'
                : 'AI 视频'

          const saved = ctx.characterStore.saveActionDirVersion(input.characterId, {
            actionType: input.actionType,
            direction: dir,
            stripBuffer,
            cols: stripRes.cols,
            rows: stripRes.rows,
            frameCount: stripRes.frameCount,
            videoBuffer,
            startNorm,
            periodNorm,
            actionEngine: effectiveEngine,
            videoResolution:
              effectiveEngine === 'video_omni' ? lockedConfig.videoResolution || '720p' : undefined,
            framingProfile: stripRes.framingProfile,
            label: `${actionLabel} · ${dir} (${engineTag})`,
            jobId: helpers.job.id,
            fallbackChroma: record.chromaHex,
          })

          itemCtx.setVersionId(saved.version.id)
          const info: SucceededStripInfo = {
            direction: dir,
            versionId: saved.version.id,
            stripBuffer,
            cols: stripRes.cols,
            rows: stripRes.rows,
            frameCount: stripRes.frameCount,
          }
          succeededDirs.push(dir)
          succeededInfoByDir[dir] = info
          return info
        })
        return result ?? null
      }

      // Stage 1: Hero direction first!
      let remainingDirs = [...scheduledDirs]
      if (stage1HeroDir && !helpers.isCancelled()) {
        const pendingStage2 = scheduledDirs.filter((d) => d !== stage1HeroDir)
        console.log(
          `[characterJobs] Hero-first Stage 1 starting: action=${input.actionType}, heroDir=${stage1HeroDir}, pendingStage2=[${pendingStage2.join(',')}]`
        )
        const heroInfo = await executeDirection(stage1HeroDir, null, null)
        remainingDirs = pendingStage2
        if (heroInfo && !helpers.isCancelled()) {
          const peak = extractAndPersistHeroPeak(
            stage1HeroDir,
            heroInfo.stripBuffer,
            heroInfo.cols,
            heroInfo.rows,
            heroInfo.frameCount,
            heroInfo.versionId
          )
          if (peak) {
            resolvedHeroDir = stage1HeroDir
            resolvedHeroPeakDataUrl = peak.peakDataUrl
          }
        }
      }

      // Stage 2: Remaining directions in parallel (bounded globally by geminiScheduler)
      if (remainingDirs.length > 0 && !helpers.isCancelled()) {
        if (stage1HeroDir || (resolvedHeroDir && resolvedHeroPeakDataUrl)) {
          const refBytes = resolvedHeroPeakDataUrl
            ? dataUrlToBuffer(resolvedHeroPeakDataUrl).length
            : 0
          console.log(
            `[characterJobs] Hero-first Stage 2 dispatching: action=${input.actionType}, dirs=[${remainingDirs.join(',')}], heroRef=${resolvedHeroDir && resolvedHeroPeakDataUrl ? `${resolvedHeroDir} (512x512, ${refBytes}B)` : 'none'}`
          )
        }
        await Promise.all(
          remainingDirs.map((dir) =>
            executeDirection(dir, resolvedHeroPeakDataUrl, resolvedHeroDir)
          )
        )
      }

      // Single-direction trial on hero direction: auto-lock its peak frame for future directions
      if (
        isCombatUnified &&
        !stage1HeroDir &&
        scheduledDirs.length === 1 &&
        !helpers.isCancelled()
      ) {
        const trialDir = scheduledDirs[0]
        const trialInfo = succeededInfoByDir[trialDir]
        if (trialInfo && (!preferredHero || preferredHero === trialDir)) {
          extractAndPersistHeroPeak(
            trialDir,
            trialInfo.stripBuffer,
            trialInfo.cols,
            trialInfo.rows,
            trialInfo.frameCount,
            trialInfo.versionId
          )
        }
      }

      // Create `actions:<actionType>` batch version covering all active/succeeded directions
      if (succeededDirs.length > 0 && !helpers.isCancelled()) {
        const latestView = ctx.characterStore.getView(input.characterId)
        const members: Partial<Record<Direction8, string>> = {}
        for (const d of DIRECTIONS_8) {
          const verId =
            succeededInfoByDir[d]?.versionId ||
            latestView?.activeVersions.actionDirs[input.actionType]?.[d]
          if (verId) members[d] = verId
        }
        const memberCount = Object.keys(members).length
        const engineTag =
          effectiveEngine === 'nb3_mocap_strip'
            ? 'NB3 动捕'
            : effectiveEngine === 'keyframe_image'
              ? 'AI 静图'
              : 'AI 视频'
        if (memberCount > 0) {
          ctx.characterStore.createActionBatch(input.characterId, {
            actionType: input.actionType,
            members,
            label: `${actionLabel} · ${engineTag} (${memberCount}向)`,
            jobId: helpers.job.id,
          })
        }

        // Auto-calibrate ONLY the directions that succeeded in THIS run!
        const shouldAutoCal = input.autoCalibrate ?? getAutoCalibrate()
        if (shouldAutoCal && !helpers.isCancelled()) {
          const calItems: { direction: Direction8; imageDataUrl: string }[] = []
          for (const d of succeededDirs) {
            const info = succeededInfoByDir[d]
            if (!info) continue
            const frames = sliceGridBuffer(
              pngBufferToPixelBuffer(info.stripBuffer),
              info.cols,
              info.rows
            ).slice(0, info.frameCount)
            if (frames.length === 0) continue
            const baseIdx = pickCalibrationBaselineFrameIndex(frames)
            const basePng = pixelBufferToPngBuffer(frames[baseIdx] ?? frames[0])
            calItems.push({
              direction: d,
              imageDataUrl: toDataUrl(basePng.toString('base64'), 'image/png'),
            })
          }

          if (calItems.length > 0) {
            try {
              helpers.reportProgress(`正在对「${actionLabel}」成功方向执行 AI 自动定标…`)
              const calRes = await svc.calibrateSpritesWithGemini(
                {
                  scope: 'action',
                  actionType: input.actionType,
                  characterName: record.name,
                  silhouetteHint: bible.silhouetteSummary,
                  chromaHex: record.chromaHex,
                  items: calItems,
                },
                settings
              )
              if (calRes.estimatedCostUsd > 0) {
                helpers.recordCost(calRes.estimatedCostUsd)
              }
              if (Object.keys(calRes.calibrations).length > 0 && !helpers.isCancelled()) {
                ctx.characterStore.updateRuler(input.characterId, {
                  scope: 'batch',
                  calibrations: {
                    actions: {
                      [input.actionType]: calRes.calibrations,
                    },
                  },
                })
              }
            } catch (calErr) {
              if (isAbortError(calErr) || helpers.isCancelled()) throw calErr
              console.warn(
                `[characterJobs] auto-calibrate action skipped (non-fatal): ${formatGeminiError(calErr)}`
              )
            }
          }
        }
      }
    },
  })

  // --------------------------------------------------------------------------
  // 8. character.calibrate
  // --------------------------------------------------------------------------
  type CalibratePrepared = z.infer<typeof characterCalibrateInputSchema>

  const calibrateJob = defineJobKind<
    z.infer<typeof characterCalibrateInputSchema>,
    CalibratePrepared
  >({
    kind: 'character.calibrate',
    step: 'refine',
    input: characterCalibrateInputSchema,
    locks: (input) => [`character:${input.characterId}/calibrate`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(MOTION_STEPS, view.progress, 'refine')
      if (input.scope === 'anchors') {
        assertStepReady(MOTION_STEPS, view.progress, 'actions')
      } else if (input.scope === 'action') {
        assertStepReady(MOTION_STEPS, view.progress, 'actions')
        if (!input.actionType) {
          throw new Error('执行动作 AI 定标时必须指定 actionType。')
        }
        const actMap = view.actions[input.actionType] || {}
        if (Object.keys(actMap).length === 0) {
          throw new Error(`动作「${resolveActionLabelZh(input.actionType)}」尚未生成任何方向序列帧。`)
        }
      }

      const scopeLabel =
        input.scope === 'master'
          ? '定妆图'
          : input.scope === 'anchors'
            ? '多向锚点'
            : `动作「${resolveActionLabelZh(input.actionType!)}」`

      return {
        title: `AI 定标（${scopeLabel}）：${view.name}`,
        target: {
          workshop: 'motion',
          assetId: view.id,
          step: 'refine',
          ...(input.actionType ? { action: input.actionType } : {}),
        },
        input,
        items: [{ key: 'calibrate', label: `AI 定标 · ${scopeLabel}` }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('calibrate', async (itemCtx) => {
        itemCtx.setProgress('正在准备定标基准帧…')
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const canonicalDirs: Direction8[] =
          record.config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
        const targetDirs =
          input.directions && input.directions.length > 0 ? input.directions : canonicalDirs

        const items: { direction: Direction8; imageDataUrl: string }[] = []

        if (input.scope === 'master') {
          if (
            !input.overrideManual &&
            record.calibrations?.master?.source === 'manual'
          ) {
            return
          }
          const masterImg = ctx.characterStore.readActiveFileBuffer(
            input.characterId,
            masterSlot()
          )
          if (masterImg) {
            items.push({
              direction: 'S',
              imageDataUrl: toDataUrl(masterImg.buffer.toString('base64'), masterImg.mimeType),
            })
          }
        } else if (input.scope === 'anchors') {
          for (const d of targetDirs) {
            if (
              !input.overrideManual &&
              record.calibrations?.anchors?.[d]?.source === 'manual'
            ) {
              continue
            }
            const img =
              ctx.characterStore.readActiveFileBuffer(input.characterId, anchorSlot(d)) ??
              (d === 'S'
                ? ctx.characterStore.readActiveFileBuffer(input.characterId, masterSlot())
                : null)
            if (img) {
              items.push({
                direction: d,
                imageDataUrl: toDataUrl(img.buffer.toString('base64'), img.mimeType),
              })
            }
          }
        } else if (input.scope === 'action' && input.actionType) {
          for (const d of targetDirs) {
            if (
              !input.overrideManual &&
              record.calibrations?.actions?.[input.actionType]?.[d]?.source === 'manual'
            ) {
              continue
            }
            const strip = ctx.characterStore.readActiveFileBuffer(
              input.characterId,
              actionDirSlot(input.actionType, d),
              'strip'
            )
            if (!strip) continue
            const cols = strip.entry.meta.cols ?? 4
            const rows = strip.entry.meta.rows ?? 1
            const frameCount = strip.entry.meta.frameCount ?? cols
            const frames = sliceGridBuffer(
              pngBufferToPixelBuffer(strip.buffer),
              cols,
              rows
            ).slice(0, frameCount)
            if (frames.length === 0) continue
            const baseIdx = pickCalibrationBaselineFrameIndex(frames)
            const basePng = pixelBufferToPngBuffer(frames[baseIdx] ?? frames[0])
            items.push({
              direction: d,
              imageDataUrl: toDataUrl(basePng.toString('base64'), 'image/png'),
            })
          }
        }

        if (items.length === 0) return

        itemCtx.setProgress(`正在调用 Gemini 视觉定标 (${items.length} 向)…`)
        const res = await svc.calibrateSpritesWithGemini(
          {
            scope: input.scope,
            actionType: input.actionType,
            characterName: record.name,
            silhouetteHint: record.bible?.silhouetteSummary,
            chromaHex: record.chromaHex,
            items,
          },
          settings
        )
        itemCtx.addCost(res.estimatedCostUsd)
        if (helpers.isCancelled()) return

        if (input.scope === 'master' && res.calibrations.S) {
          ctx.characterStore.updateRuler(input.characterId, {
            scope: 'master',
            calibration: res.calibrations.S,
          })
        } else if (input.scope === 'anchors' && Object.keys(res.calibrations).length > 0) {
          const anchorPatch: Partial<Record<Direction8, SpriteCalibrationAnchor>> = {
            ...res.calibrations,
          }
          ctx.characterStore.updateRuler(input.characterId, {
            scope: 'batch',
            calibrations: {
              anchors: anchorPatch,
              ...(anchorPatch.S ? { master: anchorPatch.S } : {}),
            },
          })
        } else if (
          input.scope === 'action' &&
          input.actionType &&
          Object.keys(res.calibrations).length > 0
        ) {
          ctx.characterStore.updateRuler(input.characterId, {
            scope: 'batch',
            calibrations: {
              actions: {
                [input.actionType]: res.calibrations,
              },
            },
          })
        }
      })
    },
  })

  // --------------------------------------------------------------------------
  // 9. character.qa
  // --------------------------------------------------------------------------
  type QaPrepared = z.infer<typeof characterQaInputSchema> & {
    resolvedActionType: ActionType
  }

  const qaJob = defineJobKind<z.infer<typeof characterQaInputSchema>, QaPrepared>({
    kind: 'character.qa',
    step: 'refine',
    input: characterQaInputSchema,
    locks: (input) => [`character:${input.characterId}/qa`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(MOTION_STEPS, view.progress, 'refine')

      const availableActions = Object.entries(view.actions)
        .filter(([, dirMap]) => Object.keys(dirMap || {}).length > 0)
        .map(([act]) => act)
      const resolvedActionType =
        input.actionType || (availableActions.includes('walk') ? 'walk' : availableActions[0] || 'walk')

      if (!input.sheetUploadId && !availableActions.includes(resolvedActionType)) {
        throw new Error('请先生成至少一个方向的动作序列帧，或上传待检精灵总表。')
      }

      return {
        title: `视觉质检（${resolveActionLabelZh(resolvedActionType)}）：${view.name}`,
        target: {
          workshop: 'motion',
          assetId: view.id,
          step: 'refine',
          action: resolvedActionType,
        },
        input: { ...input, resolvedActionType },
        items: [{ key: 'qa', label: '动作视觉质检' }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('qa', async (itemCtx) => {
        itemCtx.setProgress('正在拼接 8 方向质检总表…')
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)

        let sheetDataUrl = readUploadAsDataUrl(helpers.scope, input.sheetUploadId, uploadOptions)
        if (!sheetDataUrl) {
          const composed = composeServerActionQaSheet({
            store: ctx.characterStore,
            characterId: input.characterId,
            actionType: input.resolvedActionType,
            directionMode: record.config.directionMode,
          })
          if (!composed) {
            throw new Error('未能构建用于质检的 8 方向精灵总表。')
          }
          sheetDataUrl = toDataUrl(composed.toString('base64'), 'image/png')
        }

        const bible: CharacterBible = record.bible ?? {
          name: record.name,
          englishPrompt: record.config.prompt || record.name,
          silhouetteSummary: record.name,
          colorPalette: ['#1E293B', '#E2E8F0', '#38BDF8', '#F59E0B'],
          outfitDetails: record.config.prompt || record.name,
          accessoriesAndWeapons: 'None',
          proportionsNote: `${record.config.spriteSize}px game sprite`,
          isAsymmetrical: false,
          recommendedChromaHex: record.chromaHex,
          negativeConstraints: 'ground shadow, borders, text',
        }

        itemCtx.setProgress('正在执行 Gemini 动作视觉质检…')
        const { report, estimatedCostUsd } = await svc.evaluateSpriteSheetQA(
          sheetDataUrl,
          bible,
          settings
        )
        itemCtx.addCost(estimatedCostUsd)
        if (helpers.isCancelled()) return

        ctx.characterStore.updateQaReport(input.characterId, report)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 10. character.variant
  // --------------------------------------------------------------------------
  type VariantPrepared = z.infer<typeof characterVariantInputSchema> & {
    pinnedMasterVersionId: string
    cleanLabel: string
  }

  const variantJob = defineJobKind<z.infer<typeof characterVariantInputSchema>, VariantPrepared>({
    kind: 'character.variant',
    step: 'master',
    input: characterVariantInputSchema,
    locks: (input) => [`character:${input.characterId}/variants`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(CHARACTER_STEPS, view.progress, 'master')

      const pinnedMasterVersionId = input.masterVersionId || view.master?.versionId
      if (!view.progress.hasMaster || !pinnedMasterVersionId) {
        throw new Error('请先在「人物工坊」完成正面定妆图，再生成表情或阵营换色差分。')
      }
      const cleanLabel =
        input.label?.trim() || (input.kind === 'palette_swap' ? '阵营换色' : '表情差分')

      return {
        title: `生成角色差分「${cleanLabel}」：${view.name}`,
        target: { workshop: 'character', assetId: view.id, step: 'master' },
        input: { ...input, pinnedMasterVersionId, cleanLabel },
        items: [{ key: 'variant', label: cleanLabel }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('variant', async (itemCtx) => {
        itemCtx.setProgress(`正在生成「${input.cleanLabel}」…`)
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const masterImg = readCharacterVersionImageDataUrl(
          ctx.characterStore,
          input.characterId,
          input.pinnedMasterVersionId,
          masterSlot()
        )
        if (!masterImg) {
          throw new Error('未找到正面定妆图文件，无法生成差分。')
        }

        const isPixelStyle = ctx.stylePack.techSpecs.artRoute === 'pixel'
        const variantCallLabel =
          input.kind === 'palette_swap' ? 'variant-palette-swap' : 'variant-expression'
        const prevVariantId = itemCtx.getRecordedInteraction(variantCallLabel)
        const generated =
          input.kind === 'palette_swap'
            ? await svc.generateCharacterPaletteSwap({
                masterDataUrl: masterImg.dataUrl,
                paletteLabel: input.cleanLabel,
                palettePrompt: input.prompt,
                bible: record.bible,
                settings,
              })
            : await svc.generateCharacterExpressionVariant({
                masterDataUrl: masterImg.dataUrl,
                expressionLabel: input.cleanLabel,
                expressionPrompt: input.prompt,
                bible: record.bible,
                settings,
                isPixelStyle,
                headRatio: input.headRatio,
              })

        if (!isResumedInteraction(prevVariantId, generated.interactionId)) {
          itemCtx.addCost(generated.estimatedCostUsd)
        }
        if (helpers.isCancelled()) return

        const saved = ctx.characterStore.saveVariantVersion(input.characterId, {
          kind: input.kind,
          label: input.cleanLabel,
          prompt: input.prompt,
          pngBuffer: dataUrlToBuffer(generated.imageDataUrl),
          jobId: helpers.job.id,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 11. character.portrait (Full-body / Bust / Expression with Bidirectional Identity Ref)
  // --------------------------------------------------------------------------
  type PortraitPrepared = z.infer<typeof characterPortraitInputSchema> & {
    cleanLabel: string
    cleanPrompt: string
    needsBible?: boolean
  }

  const portraitJob = defineJobKind<z.infer<typeof characterPortraitInputSchema>, PortraitPrepared>({
    kind: 'character.portrait',
    step: 'portrait',
    input: characterPortraitInputSchema,
    locks: (input) =>
      input.needsBible
        ? [`character:${input.characterId}/portrait`, `character:${input.characterId}/bible`]
        : [`character:${input.characterId}/portrait`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const view = requireCharacterView(ctx.characterStore, input.characterId)
      assertStepReady(CHARACTER_STEPS, view.progress, 'portrait')

      const cleanPrompt =
        input.prompt?.trim() ||
        view.config.prompt?.trim() ||
        view.bible?.englishPrompt?.trim() ||
        ''
      if (!cleanPrompt && !view.master) {
        throw new Error('请先填写角色描述或生成定妆图，再生成角色立绘。')
      }
      const cleanLabel =
        input.label?.trim() ||
        (input.kind === 'full_body'
          ? '全身立绘'
          : input.kind === 'bust'
            ? '半身对话立绘'
            : '表情差分立绘')

      return {
        title: `生成角色立绘「${cleanLabel}」：${view.name}`,
        target: { workshop: 'character', assetId: view.id, step: 'portrait' },
        input: {
          ...input,
          cleanLabel,
          cleanPrompt: cleanPrompt || view.name,
          needsBible: !view.bible,
        },
        items: [{ key: 'portrait', label: cleanLabel }],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const record = ctx.characterStore.get(input.characterId)
      if (!record) throw new Error(`角色 "${input.characterId}" 不存在。`)

      await helpers.runItem('portrait', async (itemCtx) => {
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const lockedConfig = lockCharacterConfigToStylePack(record.config, ctx.stylePack)

        // Resolve bidirectional identity reference (never self-reference the slot being regenerated,
        // and prefer master over narrower expression crops when generating a bust):
        // 1) Explicit upload -> 'upload'
        // 2) For bust/expression, prefer existing full_body portrait (or bust for expression) -> 'portrait'
        // 3) Existing active Master sprite -> 'master'
        // 4) Otherwise another non-self existing portrait -> 'portrait'
        let identityRefDataUrl: string | null = null
        let identityRefRole: 'master' | 'portrait' | 'upload' | undefined

        const uploaded = readUploadAsDataUrl(helpers.scope, input.referenceUploadId, uploadOptions)
        if (uploaded) {
          identityRefDataUrl = uploaded
          identityRefRole = 'upload'
        } else {
          const targetSlotId =
            input.portraitId?.trim() ||
            (input.kind === 'full_body' ? 'full_body' : input.kind === 'bust' ? 'bust' : null)
          const existingView = ctx.characterStore.getView(input.characterId)
          const otherPortraits = (existingView?.portraits || []).filter(
            (p) => !targetSlotId || p.id !== targetSlotId
          )
          const fullBodyPortrait = otherPortraits.find((p) => p.kind === 'full_body')
          const bustPortrait = otherPortraits.find((p) => p.kind === 'bust')
          const preferredPortraitId =
            input.kind === 'expression'
              ? fullBodyPortrait?.id ?? bustPortrait?.id ?? null
              : input.kind === 'bust'
                ? fullBodyPortrait?.id ?? null
                : null
          const preferredPortrait = preferredPortraitId
            ? ctx.characterStore.readPrimaryPortraitDataUrl(input.characterId, preferredPortraitId)
            : null
          const fallbackPortrait =
            otherPortraits.length > 0
              ? ctx.characterStore.readPrimaryPortraitDataUrl(input.characterId, otherPortraits[0].id)
              : null
          const masterImg = readCharacterVersionImageDataUrl(
            ctx.characterStore,
            input.characterId,
            undefined,
            masterSlot()
          )
          if (preferredPortrait) {
            identityRefDataUrl = preferredPortrait.dataUrl
            identityRefRole = 'portrait'
          } else if (masterImg) {
            identityRefDataUrl = masterImg.dataUrl
            identityRefRole = 'master'
          } else if (fallbackPortrait) {
            identityRefDataUrl = fallbackPortrait.dataUrl
            identityRefRole = 'portrait'
          }
        }

        let bible = record.bible
        if (!bible && (lockedConfig.prompt?.trim() || input.cleanPrompt)) {
          itemCtx.setProgress('正在补全角色设定表以锁定立绘形象…')
          const bibleCfg = {
            ...lockedConfig,
            prompt: lockedConfig.prompt?.trim() || input.cleanPrompt,
            ...(identityRefDataUrl ? { referenceImageDataUrl: identityRefDataUrl } : {}),
          }
          bible = await svc.buildCharacterBible(bibleCfg, settings, null, ctx.stylePack)
          itemCtx.addCost(estimateTextCostUsd())
          if (helpers.isCancelled()) return
          ctx.characterStore.updateBible(input.characterId, bible, {
            chromaHex: bible.recommendedChromaHex,
          })
        }

        itemCtx.setProgress(
          identityRefRole === 'master'
            ? `正在参考定妆图绘制「${input.cleanLabel}」…`
            : identityRefRole === 'portrait'
              ? `正在沿用已有立绘形象绘制「${input.cleanLabel}」…`
              : `正在绘制「${input.cleanLabel}」…`
        )

        const callLabel = `portrait-${input.kind}`
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const generated = await svc.generateCharacterPortrait({
          prompt: input.cleanPrompt,
          bible,
          kind: input.kind,
          label: input.cleanLabel,
          palettePreference: lockedConfig.palettePreference,
          styleContext: ctx.styleContext,
          portraitStyleAnchorDataUrl: ctx.portraitAnchorDataUrl,
          identityRefDataUrl,
          identityRefRole,
          settings,
          signal: itemCtx.signal,
          callLabel,
        })

        if (!isResumedInteraction(prevId, generated.interactionId)) {
          itemCtx.addCost(generated.estimatedCostUsd)
        }
        if (helpers.isCancelled()) return

        const saved = ctx.characterStore.savePortraitVersion(input.characterId, {
          portraitId: input.portraitId,
          kind: input.kind,
          label: input.cleanLabel,
          prompt: input.cleanPrompt,
          pngBuffer: dataUrlToBuffer(generated.imageDataUrl),
          jobId: helpers.job.id,
          interactionId: generated.interactionId || undefined,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  return {
    bible: bibleJob,
    portrait: portraitJob,
    master: masterJob,
    editMaster: editMasterJob,
    auditMaster: auditMasterJob,
    anchors: anchorsJob,
    editAnchor: editAnchorJob,
    actions: actionsJob,
    calibrate: calibrateJob,
    qa: qaJob,
    variant: variantJob,
  }
}

export type CharacterJobKinds = ReturnType<typeof createCharacterJobKinds>

export function registerCharacterJobKinds(
  engine: JobEngine = jobEngine,
  deps: CharacterJobsDeps = {}
): CharacterJobKinds {
  const kinds = createCharacterJobKinds(deps)
  engine.register(kinds.bible)
  engine.register(kinds.portrait)
  engine.register(kinds.master)
  engine.register(kinds.editMaster)
  engine.register(kinds.auditMaster)
  engine.register(kinds.anchors)
  engine.register(kinds.editAnchor)
  engine.register(kinds.actions)
  engine.register(kinds.calibrate)
  engine.register(kinds.qa)
  engine.register(kinds.variant)
  return kinds
}

/** Default registered character job kinds bound to the process-wide `jobEngine`. */
export const characterJobKinds = registerCharacterJobKinds(jobEngine)
