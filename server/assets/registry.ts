/**
 * Unified asset kind registry driving immutable static asset serving (`assetRoutes.ts`),
 * cross-asset lineage lookup, and Bundle Hub operations across Phase 1–5 workshops.
 *
 * Phase 1 registers `character`; Phases 2–5 plug in `style`, `modular`, `scene`, `prop`, `ui`.
 */

import path from 'node:path'
import type { JobScope } from '../../shared/jobs.js'
import type { WorkshopKind } from '../../shared/pipelines.js'
import type { AssetKind, AssetLineageEntry, AssetRef, VersionMeta } from '../../shared/types.js'
import { createCharacterStore, type CharacterStore } from '../storage/characterStore.js'
import { findGamesReferencingStylePack } from '../storage/gameProjectStore.js'
import { createModularStore, type ModularStore } from '../storage/modularStore.js'
import {
  createSceneStore,
  SCENE_LAYERS_BATCH_SLOT,
  SCENE_MASTER_SLOT,
  SCENE_TILE_SLOT,
  type SceneStore,
} from '../storage/sceneStore.js'
import { propAssetRegistryEntry } from '../storage/propStore.js'
import { createStyleAssetRegistryEntry } from '../storage/stylePackStore.js'
import { uiAssetRegistryEntry } from '../storage/uiStore.js'
import { assertInsideDir, sanitizeId } from '../storage/fsUtils.js'
import type { VersionStore } from '../storage/versionStore.js'

const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')

export interface AssetScopeContext {
  scope: JobScope
  gamesRootDir?: string
  stylesRootDir?: string
}

export interface AssetListSummary {
  id: string
  name: string
  updatedAt: string
  previewUrl?: string
  lineage?: AssetLineageEntry[]
}

export interface AssetStoreAdapter {
  list(ctx: AssetScopeContext): AssetListSummary[]
  exists(ctx: AssetScopeContext, id: string): boolean
  rename?(ctx: AssetScopeContext, id: string, name: string): unknown
  remove?(ctx: AssetScopeContext, id: string): boolean
  resolveVersionFile(
    ctx: AssetScopeContext,
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null
  getVersionStore?(ctx: AssetScopeContext, id: string): VersionStore<VersionMeta> | null
}

export interface AssetRegistryEntry {
  kind: AssetKind
  workshop: WorkshopKind
  label: string
  /** Whether assets of this kind live inside `games/<gameId>/` or global `styles/` */
  scopeKind: 'game' | 'styles'
  store: AssetStoreAdapter
  primarySlot: string
  exportSlots: readonly string[]
}

export interface DownstreamLineageMatch {
  ref: AssetRef
  name: string
  relation: string
  label?: string
}

const registry = new Map<AssetKind, AssetRegistryEntry>()

export function registerAssetKind(entry: AssetRegistryEntry): void {
  registry.set(entry.kind, entry)
}

export function getAssetRegistryEntry(kind: string): AssetRegistryEntry | undefined {
  return registry.get(kind as AssetKind)
}

export function listAssetRegistryEntries(): AssetRegistryEntry[] {
  return Array.from(registry.values())
}

/**
 * Find every registered asset inside the same scope whose `lineage` references `target`.
 * Used for generic cross-asset delete protection.
 */
export function findDownstreamLineage(
  ctx: AssetScopeContext,
  target: AssetRef
): DownstreamLineageMatch[] {
  const matches: DownstreamLineageMatch[] = []
  for (const entry of registry.values()) {
    if (entry.scopeKind !== ctx.scope.kind) continue
    for (const item of entry.store.list(ctx)) {
      for (const link of item.lineage || []) {
        if (link.ref.kind !== target.kind || link.ref.id !== target.id) continue
        if (target.slot && link.ref.slot && link.ref.slot !== target.slot) continue
        matches.push({
          ref: { kind: entry.kind, id: item.id },
          name: item.name,
          relation: link.relation,
          ...(link.label ? { label: link.label } : {}),
        })
      }
    }
  }
  return matches
}

// ============================================================================
// Phase 1 Registration: Character (`games/<gameId>/characters/`)
// ============================================================================

function getCharacterStoreForContext(ctx: AssetScopeContext): CharacterStore {
  if (ctx.scope.kind !== 'game') {
    throw new Error('角色资产必须指定游戏项目作用域（gameId）。')
  }
  const gamesRoot = path.resolve(ctx.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const safeGameId = sanitizeId(ctx.scope.gameId, 'game', 48)
  const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
    errorMessage: '非法游戏项目目录路径。',
  })
  const charactersDir = assertInsideDir(gameDir, path.join(gameDir, 'characters'), {
    errorMessage: '非法角色目录路径。',
  })
  return createCharacterStore(charactersDir, { gameId: safeGameId })
}

registerAssetKind({
  kind: 'character',
  workshop: 'character',
  label: '角色',
  scopeKind: 'game',
  primarySlot: 'master',
  exportSlots: ['master', 'anchors', 'actions'],
  store: {
    list(ctx) {
      const store = getCharacterStoreForContext(ctx)
      return store.list().map((summary) => {
        const record = store.get(summary.id)
        return {
          id: summary.id,
          name: summary.name,
          updatedAt: summary.updatedAt,
          previewUrl: summary.previewUrl,
          lineage: record?.lineage || [],
        }
      })
    },
    exists(ctx, id) {
      return Boolean(getCharacterStoreForContext(ctx).get(id))
    },
    rename(ctx, id, name) {
      return getCharacterStoreForContext(ctx).rename(id, name)
    },
    remove(ctx, id) {
      return getCharacterStoreForContext(ctx).deleteCharacter(id)
    },
    resolveVersionFile(ctx, id, versionId, relPath) {
      return getCharacterStoreForContext(ctx).resolveAssetFile(id, versionId, relPath)
    },
    getVersionStore(ctx, id) {
      return getCharacterStoreForContext(ctx).getVersionStore(id)
    },
  },
})

// ============================================================================
// Phase 2 Registration: Modular (`games/<gameId>/modular/`)
// ============================================================================

function getModularStoreForContext(ctx: AssetScopeContext): ModularStore {
  if (ctx.scope.kind !== 'game') {
    throw new Error('体模装备资产必须指定游戏项目作用域（gameId）。')
  }
  const gamesRoot = path.resolve(ctx.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const safeGameId = sanitizeId(ctx.scope.gameId, 'game', 48)
  const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
    errorMessage: '非法游戏项目目录路径。',
  })
  const modularDir = assertInsideDir(gameDir, path.join(gameDir, 'modular'), {
    errorMessage: '非法体模装备目录路径。',
  })
  return createModularStore(modularDir, { gameId: safeGameId })
}

registerAssetKind({
  kind: 'modular',
  workshop: 'modular',
  label: '体模装备',
  scopeKind: 'game',
  primarySlot: 'image',
  exportSlots: ['image'],
  store: {
    list(ctx) {
      const store = getModularStoreForContext(ctx)
      return store.listAllAssets().map((asset) => ({
        id: asset.id,
        name: asset.name,
        updatedAt: asset.updatedAt,
        previewUrl: asset.imageUrl,
        lineage: asset.lineage || [],
      }))
    },
    exists(ctx, id) {
      return Boolean(getModularStoreForContext(ctx).locateAsset(id))
    },
    rename(ctx, id, name) {
      return getModularStoreForContext(ctx).renameAsset(id, name)
    },
    remove(ctx, id) {
      return getModularStoreForContext(ctx).deleteAsset(id)
    },
    resolveVersionFile(ctx, id, versionId, relPath) {
      return getModularStoreForContext(ctx).resolveVersionFile(id, versionId, relPath)
    },
    getVersionStore(ctx, id) {
      return getModularStoreForContext(ctx).getVersionStore(id)
    },
  },
})

// ============================================================================
// Phase 2 Registration: Style (`styles/<styleId>/`)
// ============================================================================

registerAssetKind(
  createStyleAssetRegistryEntry({
    findGamesReferencingStylePack,
  })
)

// ============================================================================
// Phase 3 Registration: Scene (`games/<gameId>/scenes/`)
// ============================================================================

function getSceneStoreForContext(ctx: AssetScopeContext): SceneStore {
  if (ctx.scope.kind !== 'game') {
    throw new Error('场景资产必须指定游戏项目作用域（gameId）。')
  }
  const gamesRoot = path.resolve(ctx.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const safeGameId = sanitizeId(ctx.scope.gameId, 'game', 48)
  const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
    errorMessage: '非法游戏项目目录路径。',
  })
  const scenesDir = assertInsideDir(gameDir, path.join(gameDir, 'scenes'), {
    errorMessage: '非法场景目录路径。',
  })
  return createSceneStore(scenesDir, { gameId: safeGameId })
}

registerAssetKind({
  kind: 'scene',
  workshop: 'scene',
  label: '场景',
  scopeKind: 'game',
  primarySlot: SCENE_MASTER_SLOT,
  exportSlots: [SCENE_MASTER_SLOT, SCENE_TILE_SLOT, SCENE_LAYERS_BATCH_SLOT],
  store: {
    list(ctx) {
      const store = getSceneStoreForContext(ctx)
      return store.list().map((summary) => ({
        id: summary.id,
        name: summary.name,
        updatedAt: summary.updatedAt,
        previewUrl: summary.previewUrl,
        lineage: summary.lineage || [],
      }))
    },
    exists(ctx, id) {
      return Boolean(getSceneStoreForContext(ctx).getView(id))
    },
    rename(ctx, id, name) {
      return getSceneStoreForContext(ctx).rename(id, name)
    },
    remove(ctx, id) {
      return getSceneStoreForContext(ctx).deleteScene(id)
    },
    resolveVersionFile(ctx, id, versionId, relPath) {
      return getSceneStoreForContext(ctx).resolveAssetFile(id, versionId, relPath)
    },
    getVersionStore(ctx, id) {
      return getSceneStoreForContext(ctx).getVersionStore(id)
    },
  },
})

// ============================================================================
// Phase 4 Registration: Prop (`games/<gameId>/props/`) & UI (`games/<gameId>/ui_assets/`)
// ============================================================================

registerAssetKind(propAssetRegistryEntry)
registerAssetKind(uiAssetRegistryEntry)
