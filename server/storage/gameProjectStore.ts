/**
 * Top-level Game Project store (`games/<gameId>/`).
 * Each Game Project binds an immutable `stylePackId` (live-resolved from global `styles/`)
 * and physically isolates all downstream workshops into its own folder:
 * - `games/<gameId>/game.json`
 * - `games/<gameId>/characters/`
 * - `games/<gameId>/modular/`
 * - `games/<gameId>/scenes/`
 * - `games/<gameId>/props/`
 * - `games/<gameId>/ui_assets/`
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  normalizeStyleCapabilities,
  type ColorGradeConfig,
  type CrossAssetStyleAudit,
  type GameProject,
  type GameProjectSummary,
  type Nb3ThinkingPreference,
  type PaperDollRigConfig,
  type StudioWorkspaceConfig,
  type StylePackRefInfo,
  type TextThinkingPreference,
  type UiHudThemeBinding,
} from '../../shared/types.js'
import {
  invalidateBillingGameNameCache,
  registerBillingGameNameResolver,
} from './billingStore.js'
import { createCharacterStore } from './characterStore.js'
import { createModularStore } from './modularStore.js'
import { createPropStore } from './propStore.js'
import { createSceneStore } from './sceneStore.js'
import {
  defaultStyleStore,
  type StylePackStore,
} from './stylePackStore.js'
import { createUiStore } from './uiStore.js'
import {
  assertInsideDir,
  atomicWriteJson,
  sanitizeId,
} from './fsUtils.js'

const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')
const STUDIO_CONFIG_FILENAME = '_studio_config.json'

export function sanitizeGameProjectId(raw: string): string {
  return sanitizeId(raw, 'game', 48)
}

export interface CreateGameProjectInput {
  id?: string
  name: string
  description?: string
  stylePackId: string
}

export interface UpdateGameProjectPatch {
  name?: string
  description?: string
  stylePackId?: string
  colorGrade?: ColorGradeConfig
  paperDollRig?: PaperDollRigConfig
  uiHudBinding?: UiHudThemeBinding
  lastBundleAudit?: CrossAssetStyleAudit | null
  lastOpenedCharacterId?: string | null
  lastOpenedSceneId?: string | null
}

export interface GameScopedStores {
  gameId: string
  gameDir: string
  characters: ReturnType<typeof createCharacterStore>
  modular: ReturnType<typeof createModularStore>
  scenes: ReturnType<typeof createSceneStore>
  props: ReturnType<typeof createPropStore>
  ui: ReturnType<typeof createUiStore>
}

export function createGameProjectStore(
  gamesRootDir = DEFAULT_GAMES_DIR,
  styleStore: StylePackStore = defaultStyleStore
) {
  const rootDir = path.resolve(gamesRootDir)
  const studioConfigPath = path.join(rootDir, STUDIO_CONFIG_FILENAME)
  const scopedCache = new Map<string, GameScopedStores>()

  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getGameDir = (rawId: string): { safeId: string; dir: string } => {
    const safeId = sanitizeGameProjectId(rawId)
    const dir = assertInsideDir(rootDir, path.join(rootDir, safeId), {
      errorMessage: '非法游戏项目目录路径',
    })
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, 'game.json')

  const readGameFromDir = (dir: string): GameProject | null => {
    const mPath = manifestPathFor(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<GameProject>
      if (!parsed || typeof parsed !== 'object' || !parsed.stylePackId) return null
      const id = sanitizeGameProjectId(String(parsed.id || path.basename(dir)))
      return {
        version: 1,
        id,
        name: String(parsed.name || '未命名游戏项目'),
        description: typeof parsed.description === 'string' ? parsed.description : undefined,
        stylePackId: String(parsed.stylePackId),
        colorGrade: parsed.colorGrade,
        paperDollRig: parsed.paperDollRig,
        uiHudBinding: parsed.uiHudBinding,
        lastBundleAudit: parsed.lastBundleAudit ?? null,
        lastOpenedCharacterId: parsed.lastOpenedCharacterId ?? null,
        lastOpenedSceneId: parsed.lastOpenedSceneId ?? null,
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      }
    } catch (err) {
      console.error(`[gameProjectStore] Failed to parse game manifest at ${mPath}:`, err)
      return null
    }
  }

  const writeGameToDir = (dir: string, game: GameProject): GameProject => {
    const next: GameProject = {
      ...game,
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(manifestPathFor(dir), next)
    return next
  }

  const getScopedStores = (gameId: string): GameScopedStores => {
    const { safeId, dir } = getGameDir(gameId)
    const cached = scopedCache.get(safeId)
    if (cached) return cached
    const stores: GameScopedStores = {
      gameId: safeId,
      gameDir: dir,
      characters: createCharacterStore(path.join(dir, 'characters'), {
        gameId: safeId,
        resolveCapabilities: () => {
          const game = readGameFromDir(dir)
          if (!game) return null
          const pack = styleStore.loadStylePack(game.stylePackId, findGamesReferencingStylePack)
          if (!pack) return null
          return {
            capabilities: normalizeStyleCapabilities(
              pack.techSpecs.artRoute,
              pack.capabilities,
              pack.techSpecs.defaultSpriteSize
            ),
            defaultSpriteSize: pack.techSpecs.defaultSpriteSize,
          }
        },
      }),
      modular: createModularStore(path.join(dir, 'modular'), { gameId: safeId }),
      scenes: createSceneStore(path.join(dir, 'scenes'), { gameId: safeId }),
      props: createPropStore(path.join(dir, 'props'), { gameId: safeId }),
      ui: createUiStore(path.join(dir, 'ui_assets'), { gameId: safeId }),
    }
    scopedCache.set(safeId, stores)
    return stores
  }

  const readAllGames = (): GameProject[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: GameProject[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
      const g = readGameFromDir(path.join(rootDir, ent.name))
      if (g) out.push(g)
    }
    return out
  }

  const findGamesReferencingStylePack = (stylePackId: string): StylePackRefInfo[] => {
    const out: StylePackRefInfo[] = []
    for (const g of readAllGames()) {
      if (g.stylePackId === stylePackId) {
        out.push({ id: g.id, name: g.name })
      }
    }
    return out
  }

  const toSummary = (game: GameProject): GameProjectSummary => {
    const stylePack = styleStore.loadStylePack(game.stylePackId, findGamesReferencingStylePack)
    const stores = getScopedStores(game.id)
    const characters = stores.characters.list()
    const bodies = stores.modular.listBaseBodies()
    const parts = stores.modular.listEquipmentParts()
    const scenes = stores.scenes.list()
    const props = stores.props.list()
    const uiAssets = stores.ui.list()

    const previewUrl =
      characters.find((c) => c.previewUrl)?.previewUrl ||
      scenes.find((s) => s.previewUrl)?.previewUrl ||
      bodies.find((b) => b.imageUrl)?.imageUrl ||
      stylePack?.benchmarks?.neutral_char?.imageUrl ||
      undefined

    const total =
      characters.length +
      bodies.length +
      parts.length +
      scenes.length +
      props.length +
      uiAssets.length

    return {
      id: game.id,
      name: game.name,
      description: game.description,
      stylePackId: game.stylePackId,
      stylePackName: stylePack?.name || game.stylePackId,
      styleArtRoute: stylePack?.techSpecs.artRoute || 'hd_2d',
      stylePerspective: stylePack?.techSpecs.perspective || 'topdown_34',
      styleParentName: stylePack?.parentStylePackName ?? null,
      counts: {
        characters: characters.length,
        modularBodies: bodies.length,
        modularParts: parts.length,
        scenes: scenes.length,
        props: props.length,
        uiAssets: uiAssets.length,
        total,
      },
      previewUrl,
      createdAt: game.createdAt,
      updatedAt: game.updatedAt,
    }
  }

  const listGameProjects = (): GameProjectSummary[] => {
    const games = readAllGames()
    return games.map(toSummary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadGameProject = (id: string): GameProject | null => {
    ensureRoot()
    const { dir } = getGameDir(id)
    return readGameFromDir(dir)
  }

  const createGameProject = (input: CreateGameProjectInput): GameProject => {
    ensureRoot()
    const name = input.name?.trim()
    if (!name) throw new Error('请输入游戏项目名称。')
    const stylePackId = input.stylePackId?.trim()
    if (!stylePackId) throw new Error('创建游戏项目时必须先选择一套风格包。')

    const pack = styleStore.loadStylePack(stylePackId)
    if (!pack) throw new Error(`所选风格包 "${stylePackId}" 不存在。`)

    const baseId = sanitizeGameProjectId(input.id || name)
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    const { safeId, dir } = getGameDir(candidate)
    fs.mkdirSync(path.join(dir, 'characters'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'modular'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'props'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'ui_assets'), { recursive: true })

    const now = new Date().toISOString()
    const game: GameProject = {
      version: 1,
      id: safeId,
      name,
      description: input.description?.trim() || undefined,
      stylePackId: pack.id,
      lastBundleAudit: null,
      lastOpenedCharacterId: null,
      lastOpenedSceneId: null,
      createdAt: now,
      updatedAt: now,
    }
    const saved = writeGameToDir(dir, game)
    invalidateBillingGameNameCache(safeId)
    return saved
  }

  const updateGameProject = (id: string, patch: UpdateGameProjectPatch): GameProject => {
    ensureRoot()
    const { dir } = getGameDir(id)
    const existing = readGameFromDir(dir)
    if (!existing) throw new Error(`游戏项目 "${id}" 不存在。`)

    if (patch.stylePackId !== undefined && patch.stylePackId !== existing.stylePackId) {
      throw new Error(
        '游戏项目创建后绑定的风格已锁定，不可更换风格包；如需微调配方/后期能力，请前往风格实验室调整原风格，或新建游戏项目。'
      )
    }

    if (patch.name !== undefined) existing.name = patch.name.trim() || existing.name
    if (patch.description !== undefined) {
      existing.description = patch.description.trim() || undefined
    }
    if (patch.colorGrade !== undefined) existing.colorGrade = patch.colorGrade
    if (patch.paperDollRig !== undefined) existing.paperDollRig = patch.paperDollRig
    if (patch.uiHudBinding !== undefined) existing.uiHudBinding = patch.uiHudBinding
    if (patch.lastBundleAudit !== undefined) existing.lastBundleAudit = patch.lastBundleAudit
    if (patch.lastOpenedCharacterId !== undefined) {
      existing.lastOpenedCharacterId = patch.lastOpenedCharacterId
    }
    if (patch.lastOpenedSceneId !== undefined) {
      existing.lastOpenedSceneId = patch.lastOpenedSceneId
    }

    const saved = writeGameToDir(dir, existing)
    invalidateBillingGameNameCache(existing.id)
    return saved
  }

  const deleteGameProject = (id: string): boolean => {
    ensureRoot()
    const { safeId, dir } = getGameDir(id)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    scopedCache.delete(safeId)
    invalidateBillingGameNameCache(safeId)
    return true
  }

  // --- Global Studio Workspace Config (`games/_studio_config.json`) ---

  const ALLOWED_TEXT_MODELS = new Set([
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-argon',
    'gemini-3.5-flash-lite',
  ])
  const ALLOWED_IMAGE_SIZES = new Set(['1K', '2K', '4K'])

  const normalizePersistedModels = (
    raw: unknown
  ): StudioWorkspaceConfig['models'] | undefined => {
    if (!raw || typeof raw !== 'object') return undefined
    const r = raw as Record<string, unknown>
    const out: NonNullable<StudioWorkspaceConfig['models']> = {}
    if (typeof r.textModel === 'string' && ALLOWED_TEXT_MODELS.has(r.textModel)) {
      out.textModel = r.textModel as NonNullable<StudioWorkspaceConfig['models']>['textModel']
    }
    if (typeof r.imageSize === 'string' && ALLOWED_IMAGE_SIZES.has(r.imageSize)) {
      out.imageSize = r.imageSize as NonNullable<StudioWorkspaceConfig['models']>['imageSize']
    }
    if (typeof r.batchImageSize === 'string' && ALLOWED_IMAGE_SIZES.has(r.batchImageSize)) {
      out.batchImageSize = r.batchImageSize as NonNullable<StudioWorkspaceConfig['models']>['batchImageSize']
    }
    return Object.keys(out).length > 0 ? out : undefined
  }

  const normalizeImageThinking = (raw: unknown): Nb3ThinkingPreference =>
    raw === 'minimal' || raw === 'medium' || raw === 'high' ? raw : 'auto'

  const normalizeTextThinking = (raw: unknown): TextThinkingPreference =>
    raw === 'low' || raw === 'medium' || raw === 'high' ? raw : 'auto'

  const getStudioConfig = (): StudioWorkspaceConfig => {
    ensureRoot()
    const defaults: StudioWorkspaceConfig = {
      defaultSyncExport: {
        targetDir: '',
        preset: 'godot4',
        createSubfolder: true,
      },
      lastOpenedGameId: null,
      lastOpenedStylePackId: null,
      lastOpenedSceneId: null,
      qualityTier: 'preview_1k',
      imageThinkingLevel: 'auto',
      textThinkingLevel: 'auto',
      autoCalibrateOnGenerate: true,
      csdScoringEnabled: true,
    }
    if (!fs.existsSync(studioConfigPath)) return defaults
    try {
      const parsed = JSON.parse(fs.readFileSync(studioConfigPath, 'utf8')) as Partial<StudioWorkspaceConfig>
      return {
        defaultSyncExport: {
          ...defaults.defaultSyncExport,
          ...(parsed.defaultSyncExport || {}),
        },
        lastOpenedGameId: parsed.lastOpenedGameId ?? null,
        lastOpenedStylePackId: parsed.lastOpenedStylePackId ?? null,
        lastOpenedSceneId: parsed.lastOpenedSceneId ?? null,
        ...(normalizePersistedModels(parsed.models)
          ? { models: normalizePersistedModels(parsed.models) }
          : {}),
        qualityTier: parsed.qualityTier === 'production_2k' ? 'production_2k' : 'preview_1k',
        imageThinkingLevel: normalizeImageThinking(parsed.imageThinkingLevel),
        textThinkingLevel: normalizeTextThinking(parsed.textThinkingLevel),
        autoCalibrateOnGenerate: parsed.autoCalibrateOnGenerate !== false,
        csdScoringEnabled: parsed.csdScoringEnabled !== false,
      }
    } catch (err) {
      console.error(`[gameProjectStore] Failed to parse studio config ${studioConfigPath}:`, err)
      return defaults
    }
  }

  const updateStudioConfig = (patch: Partial<StudioWorkspaceConfig>): StudioWorkspaceConfig => {
    ensureRoot()
    const current = getStudioConfig()
    const next: StudioWorkspaceConfig = {
      defaultSyncExport: {
        ...current.defaultSyncExport,
        ...(patch.defaultSyncExport || {}),
      },
      lastOpenedGameId:
        patch.lastOpenedGameId !== undefined ? patch.lastOpenedGameId : current.lastOpenedGameId,
      lastOpenedStylePackId:
        patch.lastOpenedStylePackId !== undefined
          ? patch.lastOpenedStylePackId
          : current.lastOpenedStylePackId,
      lastOpenedSceneId:
        patch.lastOpenedSceneId !== undefined ? patch.lastOpenedSceneId : current.lastOpenedSceneId,
      ...(patch.models !== undefined || current.models
        ? {
            models: normalizePersistedModels({
              ...(current.models || {}),
              ...(patch.models || {}),
            }),
          }
        : {}),
      qualityTier:
        patch.qualityTier !== undefined
          ? patch.qualityTier === 'production_2k'
            ? 'production_2k'
            : 'preview_1k'
          : current.qualityTier || 'preview_1k',
      imageThinkingLevel:
        patch.imageThinkingLevel !== undefined
          ? normalizeImageThinking(patch.imageThinkingLevel)
          : normalizeImageThinking(current.imageThinkingLevel),
      textThinkingLevel:
        patch.textThinkingLevel !== undefined
          ? normalizeTextThinking(patch.textThinkingLevel)
          : normalizeTextThinking(current.textThinkingLevel),
      autoCalibrateOnGenerate:
        patch.autoCalibrateOnGenerate !== undefined
          ? Boolean(patch.autoCalibrateOnGenerate)
          : current.autoCalibrateOnGenerate !== false,
      csdScoringEnabled:
        patch.csdScoringEnabled !== undefined
          ? Boolean(patch.csdScoringEnabled)
          : current.csdScoringEnabled !== false,
    }
    atomicWriteJson(studioConfigPath, next)
    return next
  }

  return {
    listGameProjects,
    loadGameProject,
    createGameProject,
    updateGameProject,
    deleteGameProject,
    getScopedStores,
    findGamesReferencingStylePack,
    toSummary,
    getStudioConfig,
    updateStudioConfig,
  }
}

export type GameProjectStore = ReturnType<typeof createGameProjectStore>

export const defaultGameProjectStore = createGameProjectStore(DEFAULT_GAMES_DIR, defaultStyleStore)

export const loadGameProject = defaultGameProjectStore.loadGameProject
export const updateGameProject = defaultGameProjectStore.updateGameProject
export const getGameScopedStores = defaultGameProjectStore.getScopedStores
export const findGamesReferencingStylePack = defaultGameProjectStore.findGamesReferencingStylePack
export const getStudioConfig = defaultGameProjectStore.getStudioConfig
export const updateStudioConfig = defaultGameProjectStore.updateStudioConfig

registerBillingGameNameResolver((gameId) => {
  try {
    return loadGameProject(gameId)?.name ?? null
  } catch {
    return null
  }
})
