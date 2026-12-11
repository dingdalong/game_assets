/**
 * Shared helpers reused across all 7 `server/jobs/kinds/*Jobs.ts` modules:
 * - Game scope validation & unified game/style context resolution
 * - Interaction resume detection (`isResumedInteraction`)
 * - Temporary upload verification, reading, and consumption (delegating to `uploadRoutes` + `inferImageMimeFromExt`)
 */

import fs from 'node:fs'
import path from 'node:path'
import type { JobScope } from '../../shared/jobs.js'
import {
  normalizeStyleCapabilities,
  type GameProject,
  type StyleBenchmarkSlot,
  type StyleCapabilities,
  type StylePack,
} from '../../shared/types.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../routes/uploadRoutes.js'
import { toDataUrl } from '../services/geminiClient.js'
import type { StylePackGenerationContext } from '../services/spriteGenerator.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
  type GameScopedStores,
} from '../storage/gameProjectStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import { inferImageMimeFromExt } from '../trpc/routerHelpers.js'

export interface BaseResolvedGameJobContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  stores: GameScopedStores
}

/**
 * Resolve a Game Project, its locked StylePack (with inheritance applied), normalized
 * `StyleCapabilities`, style benchmark anchor image, and isolated per-game stores.
 */
export function resolveBaseGameJobContext(
  gameId: string,
  options?: {
    preferredAnchorSlot?: StyleBenchmarkSlot
    skipStores?: boolean
  }
): BaseResolvedGameJobContext {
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
  const preferredSlot = options?.preferredAnchorSlot
  const anchorDataUrl =
    (preferredSlot && preferredSlot !== 'neutral_char'
      ? readStyleAnchorDataUrl(stylePack.id, preferredSlot)
      : null) ?? readStyleAnchorDataUrl(stylePack.id, 'neutral_char')
  const stores = options?.skipStores
    ? (undefined as unknown as GameScopedStores)
    : getGameScopedStores(game.id)
  return {
    gameId: game.id,
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    stores,
  }
}

export function requireGameScope(scope: JobScope, taskLabel = '该任务'): string {
  if (scope.kind !== 'game' || !scope.gameId) {
    throw new Error(`${taskLabel}必须在具体游戏项目作用域内运行。`)
  }
  return scope.gameId
}

export function isResumedInteraction(
  prevId: string | undefined,
  returnedId: string | undefined
): boolean {
  return Boolean(prevId && returnedId && prevId === returnedId)
}

export function assertUploadExists(
  scope: JobScope,
  uploadId: string | null | undefined,
  uploadOptions: UploadStorageOptions | undefined,
  label = ''
): void {
  if (!uploadId) return
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到${label}上传文件 "${uploadId}"，请重新上传后再试。`)
  }
}

export function readUploadFileDetails(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): { buffer: Buffer; mimeType: string; extension: string; dataUrl: string } {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到上传文件 "${uploadId}"，请重新上传后再试。`)
  }
  const buffer = fs.readFileSync(filePath)
  const extension = path.extname(filePath).toLowerCase() || '.png'
  const mimeType = inferImageMimeFromExt(extension)
  return {
    buffer,
    mimeType,
    extension,
    dataUrl: toDataUrl(buffer.toString('base64'), mimeType),
  }
}

export function readUploadAsDataUrl(
  scope: JobScope,
  uploadId: string | null | undefined,
  uploadOptions?: UploadStorageOptions
): string | null {
  if (!uploadId) return null
  return readUploadFileDetails(scope, uploadId, uploadOptions).dataUrl
}

import type { VersionEntry, VersionMeta } from '../../shared/types.js'
import type { VersionStore } from '../storage/versionStore.js'

export function readVersionOrActiveImageDataUrl<TSlot extends string>(
  store: {
    getVersionStore: (id: string) => VersionStore<VersionMeta> | null
    resolveAssetFile: (
      id: string,
      versionId: string,
      relPath: string
    ) => { absPath: string; mimeType: string } | null
    readActiveFileBuffer: (
      id: string,
      slot: TSlot,
      fileKey?: string
    ) => {
      versionId: string
      buffer: Buffer
      mimeType: string
      entry: VersionEntry<VersionMeta>
    } | null
  },
  assetId: string,
  versionId: string | null | undefined,
  fallbackSlot: TSlot,
  options?: { fileKey?: string; requireMatchingSlot?: boolean }
): { dataUrl: string; buffer: Buffer; versionId: string } | null {
  const fileKey = options?.fileKey ?? 'image'
  if (versionId) {
    const entry = store.getVersionStore(assetId)?.get(versionId)
    if (entry && (!options?.requireMatchingSlot || entry.slot === fallbackSlot)) {
      const rel =
        entry.files[fileKey] ||
        entry.files.image ||
        entry.files.strip ||
        Object.values(entry.files)[0]
      const resolved = rel ? store.resolveAssetFile(assetId, entry.id, rel) : null
      if (resolved) {
        const buffer = fs.readFileSync(resolved.absPath)
        return {
          versionId: entry.id,
          buffer,
          dataUrl: toDataUrl(buffer.toString('base64'), resolved.mimeType),
        }
      }
    }
  }
  const active = store.readActiveFileBuffer(assetId, fallbackSlot, fileKey)
  if (!active) return null
  return {
    versionId: active.versionId,
    buffer: active.buffer,
    dataUrl: toDataUrl(active.buffer.toString('base64'), active.mimeType),
  }
}

export function consumeUploadBuffer(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions,
  label = ''
): { buffer: Buffer; extension: string; mimeType: string } {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到${label}上传文件 "${uploadId}"，请重新上传后再试。`)
  }
  const buffer = fs.readFileSync(filePath)
  const extension = path.extname(filePath).toLowerCase() || '.png'
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup races
  }
  return { buffer, extension, mimeType: inferImageMimeFromExt(extension) }
}
