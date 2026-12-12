import { useCallback, useDeferredValue, useMemo } from 'react'
import {
  CANONICAL_5,
  computeBakedProcessHash,
  computeCanonicalBodyPx,
  CORE_STUDIO_ACTION_FPS,
  DIRECTIONS_8,
  MIRROR_SOURCE,
  resolveActionCanvasScale,
  resolveImmediateProcessConfig,
  resolveWorldMetrics,
  type ActionType,
  type AssetChromaSource,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type MotionClipMeta,
  type PixelProcessConfig,
  type StylePack,
  type WorldMetricsSpec,
} from '@shared/types'
import type { CharacterView } from '@shared/character'
import {
  createPixelBuffer,
  mirrorHorizontal,
  processSpriteBatch,
  type PixelBuffer,
} from '@shared/pixelCore'
import { buildProcessed8DirAction, padAnchorFootAligned as padAnchorBase } from '@/lib/pixelEngine'
import {
  resolveAnimatedDirections,
  type PlayableActionPool,
  type PlayableCharacterRuntime,
} from '@/lib/characterRuntime'
import type { PreviewActionState } from '@/lib/previewState'
import type { PendingFrameOverride } from '../editorStore'

export interface ProcessedActionResult {
  framesByDir: Record<Direction8, PixelBuffer[]>
  palette: string[]
  scaleClamped: boolean
}

export interface UseProcessedCharacterParams {
  view: CharacterView | null
  characterName: string
  config: CharacterConfig
  processConfig: PixelProcessConfig
  calibrations: CharacterCalibrationMap
  actionOffsets: Record<string, Partial<Record<Direction8, FrameOffset[]>>>
  actionFps: Record<string, number>
  activeAction: ActionType
  stylePack: StylePack | null
  motionCatalog: MotionClipMeta[]
  rawMasterBuf: PixelBuffer | null
  rawAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawActionFrames: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>>
  actionManualOverrides: Partial<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  >
  pendingFrameOverrides?: Record<string, PendingFrameOverride>
  bakedMaster?: { hash: string; buffer: PixelBuffer } | null
  bakedActions?: Partial<
    Record<ActionType, Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>>
  >
  /** Skip processing 8-direction anchors when current step only renders Master (L-020 / L-026) */
  computeAnchors?: boolean
  /** Skip processing action sequences when current step only renders Master or Anchors (L-020 / L-026) */
  computeActions?: boolean
}

export interface UseProcessedCharacterResult {
  effectiveProcessConfig: PixelProcessConfig
  worldMetrics: WorldMetricsSpec
  canonicalBodyPx: number
  standardBodyPx: number
  expectedMasterBakedHash: string
  processedMaster: PixelBuffer | null
  processedAnchors: Partial<Record<Direction8, PixelBuffer>>
  staticAnchors8Dir: Partial<Record<Direction8, PixelBuffer>>
  processedWalk: ProcessedActionResult
  processedIdle: ProcessedActionResult
  processedAttack: ProcessedActionResult
  processedActiveAction: ProcessedActionResult
  activeActionFrameSize: number
  activeActionAnimatedDirs: Direction8[]
  runtime: PlayableCharacterRuntime
  computeActionDirBakedHash: (action: ActionType, dir: Direction8) => string
  buildActionForExport: (
    action: ActionType,
    rawOverride?: Partial<Record<Direction8, PixelBuffer[]>>
  ) => {
    framesByDir: Record<Direction8, PixelBuffer[]>
    frameSize: number
    frameCount: number
    fps: number
    loop: boolean
  }
}

const padAnchorFootAligned = (candidate: PixelBuffer, targetSize: number): PixelBuffer =>
  padAnchorBase(candidate, targetSize, { skipIfLarger: true })

/**
 * Core reactive pixel-derivation pipeline for the Character Workshop.
 * Strictly upholds performance lessons:
 * - L-020: Uses `resolveImmediateProcessConfig` so discrete switches (targetSize, outputMode,
 *   checkboxes, character switches) take effect on frame 1 while continuous sliders stay smooth.
 * - L-026: Relies on `buildProcessed8DirAction`'s 4-slot exact-input deduplication cache (StrictMode safe).
 * - L-027: Passes `skipMasterSheet: true` so giant 8xN export sheets are ONLY composed on export click.
 */
export function useProcessedCharacter(
  params: UseProcessedCharacterParams
): UseProcessedCharacterResult {
  const {
    view,
    characterName,
    config,
    processConfig,
    calibrations,
    actionOffsets,
    actionFps,
    activeAction,
    stylePack,
    motionCatalog,
    rawMasterBuf,
    rawAnchors,
    rawActionFrames,
    actionManualOverrides,
    pendingFrameOverrides = {},
    bakedMaster = null,
    bakedActions = {},
    computeAnchors = true,
    computeActions = true,
  } = params

  // L-020: Only defer continuous slider drags; discrete switches apply immediately on Frame 1!
  const deferredProcessConfig = useDeferredValue(processConfig)
  const effectiveProcessConfig = useMemo(
    () => resolveImmediateProcessConfig(processConfig, deferredProcessConfig),
    [processConfig, deferredProcessConfig]
  )

  const worldMetrics = useMemo<WorldMetricsSpec>(
    () => resolveWorldMetrics(stylePack, effectiveProcessConfig.outputMode !== 'hd_smooth'),
    [stylePack, effectiveProcessConfig.outputMode]
  )

  const heightScale =
    typeof config.heightScale === 'number' && Number.isFinite(config.heightScale)
      ? Math.max(0.35, Math.min(2.0, config.heightScale))
      : 1.0

  const standardBodyPx = useMemo(
    () => computeCanonicalBodyPx(effectiveProcessConfig.targetSize, worldMetrics, 1.0),
    [effectiveProcessConfig.targetSize, worldMetrics]
  )
  const canonicalBodyPx = useMemo(
    () => computeCanonicalBodyPx(effectiveProcessConfig.targetSize, worldMetrics, heightScale),
    [effectiveProcessConfig.targetSize, worldMetrics, heightScale]
  )

  // Merge server-persisted overrides with un-flushed local editorStore overrides
  const mergedManualOverrides = useMemo(() => {
    const out: Partial<
      Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
    > = {}
    for (const [act, dirMap] of Object.entries(actionManualOverrides)) {
      if (!dirMap) continue
      out[act] = {}
      for (const [dir, frameMap] of Object.entries(dirMap) as [
        Direction8,
        Record<number, PixelBuffer>,
      ][]) {
        out[act]![dir] = { ...frameMap }
      }
    }
    for (const ov of Object.values(pendingFrameOverrides)) {
      if (!out[ov.actionType]) out[ov.actionType] = {}
      if (!out[ov.actionType]![ov.direction]) out[ov.actionType]![ov.direction] = {}
      if (ov.buffer) {
        out[ov.actionType]![ov.direction]![ov.frameIndex] = ov.buffer
      } else {
        delete out[ov.actionType]![ov.direction]![ov.frameIndex]
      }
    }
    return out
  }, [actionManualOverrides, pendingFrameOverrides])

  // Per-version true recorded chromaSource maps
  const anchorChromaMap = useMemo(() => {
    const map: Partial<Record<Direction8, AssetChromaSource>> = {}
    if (view?.anchors) {
      for (const dir of DIRECTIONS_8) {
        const c = view.anchors[dir]?.chromaSource
        if (c) map[dir] = c
      }
    }
    return map
  }, [view?.anchors])

  const actionChromaMap = useMemo(() => {
    const map: Partial<Record<ActionType, Partial<Record<Direction8, AssetChromaSource>>>> = {}
    if (view?.actions) {
      for (const [act, dirMap] of Object.entries(view.actions)) {
        if (!dirMap) continue
        map[act] = {}
        for (const dir of DIRECTIONS_8) {
          const c = dirMap[dir]?.chromaSource
          if (c) map[act]![dir] = c
        }
      }
    }
    return map
  }, [view?.actions])

  // 1. Processed Master Portrait
  const masterCal = calibrations.master || calibrations.anchors?.S || null
  const expectedMasterBakedHash = useMemo(
    () =>
      computeBakedProcessHash({
        processConfig: effectiveProcessConfig,
        canonicalBodyPx,
        targetSize: effectiveProcessConfig.targetSize,
        calibration: masterCal,
      }),
    [effectiveProcessConfig, canonicalBodyPx, masterCal]
  )

  const processedMaster = useMemo<PixelBuffer | null>(() => {
    if (bakedMaster && bakedMaster.hash === expectedMasterBakedHash) {
      return bakedMaster.buffer
    }
    if (!rawMasterBuf) return null
    const masterChroma = view?.master?.chromaSource
    return (
      processSpriteBatch([rawMasterBuf], effectiveProcessConfig, ['S'], {
        fixedTargetBodyPx: canonicalBodyPx,
        calibrationsByGroup: masterCal ? { S: masterCal } : undefined,
        chromaHexByGroup: masterChroma ? { S: masterChroma } : undefined,
      }).frames[0] ?? null
    )
  }, [
    bakedMaster,
    expectedMasterBakedHash,
    rawMasterBuf,
    effectiveProcessConfig,
    canonicalBodyPx,
    masterCal,
    view?.master?.chromaSource,
  ])

  // 2. Processed 8-Direction Anchors
  const anchorsEffectiveMode: DirectionMode =
    config.directionMode === 'full_8' && Boolean(rawAnchors.SW || rawAnchors.W || rawAnchors.NW)
      ? 'full_8'
      : 'mirror_5'

  const processedAnchors = useMemo<Partial<Record<Direction8, PixelBuffer>>>(() => {
    if (!computeAnchors) return {}
    const canonicalDirs: Direction8[] =
      anchorsEffectiveMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
    const list: PixelBuffer[] = []
    const dirs: Direction8[] = []
    for (const dir of canonicalDirs) {
      const buf = rawAnchors[dir]
      if (buf) {
        list.push(buf)
        dirs.push(dir)
      }
    }
    const out: Partial<Record<Direction8, PixelBuffer>> = {}
    if (list.length > 0) {
      const { frames } = processSpriteBatch(list, effectiveProcessConfig, dirs, {
        fixedTargetBodyPx: canonicalBodyPx,
        calibrationsByGroup: calibrations.anchors,
        chromaHexByGroup: anchorChromaMap,
      })
      dirs.forEach((d, i) => {
        out[d] = frames[i]
      })
      for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [
        Direction8,
        Direction8,
      ][]) {
        if ((anchorsEffectiveMode === 'mirror_5' || !out[targetDir]) && out[srcDir]) {
          out[targetDir] = mirrorHorizontal(out[srcDir]!)
        }
      }
    }
    return out
  }, [
    computeAnchors,
    anchorsEffectiveMode,
    rawAnchors,
    effectiveProcessConfig,
    canonicalBodyPx,
    calibrations.anchors,
    anchorChromaMap,
  ])

  const staticAnchors8Dir = useMemo<Partial<Record<Direction8, PixelBuffer>>>(() => {
    const out: Partial<Record<Direction8, PixelBuffer>> = {}
    const fallback = processedAnchors.S || processedMaster || undefined
    for (const dir of DIRECTIONS_8) {
      const buf = processedAnchors[dir] || fallback
      if (buf) out[dir] = buf
    }
    return out
  }, [processedAnchors, processedMaster])

  // Decouple core actions (walk / idle / attack) from `motionCatalog` reference changes (L-020)
  const walkTargetSize = useMemo(
    () =>
      Math.round(
        effectiveProcessConfig.targetSize *
          resolveActionCanvasScale('walk', config.actionCanvasScales, 'standard')
      ),
    [effectiveProcessConfig.targetSize, config.actionCanvasScales]
  )
  const idleTargetSize = useMemo(
    () =>
      Math.round(
        effectiveProcessConfig.targetSize *
          resolveActionCanvasScale('idle', config.actionCanvasScales, 'standard')
      ),
    [effectiveProcessConfig.targetSize, config.actionCanvasScales]
  )
  const attackTargetSize = useMemo(
    () =>
      Math.round(
        effectiveProcessConfig.targetSize *
          resolveActionCanvasScale('attack', config.actionCanvasScales, 'wide_attack')
      ),
    [effectiveProcessConfig.targetSize, config.actionCanvasScales]
  )

  const activeCustomFramingProfile = useMemo(() => {
    if (activeAction === 'walk' || activeAction === 'idle' || activeAction === 'attack') {
      return undefined
    }
    return motionCatalog.find((m) => m.id === activeAction)?.framingProfile
  }, [activeAction, motionCatalog])

  const resolveActionTargetSize = useCallback(
    (action: ActionType) => {
      if (action === 'walk') return walkTargetSize
      if (action === 'idle') return idleTargetSize
      if (action === 'attack') return attackTargetSize
      const framing =
        action === activeAction
          ? activeCustomFramingProfile
          : motionCatalog.find((m) => m.id === action)?.framingProfile
      const mult = resolveActionCanvasScale(action, config.actionCanvasScales, framing)
      return Math.round(effectiveProcessConfig.targetSize * mult)
    },
    [
      walkTargetSize,
      idleTargetSize,
      attackTargetSize,
      activeAction,
      activeCustomFramingProfile,
      motionCatalog,
      config.actionCanvasScales,
      effectiveProcessConfig.targetSize,
    ]
  )

  const resolveActionProcessConfig = useCallback(
    (action: ActionType): PixelProcessConfig => {
      const sz = resolveActionTargetSize(action)
      return sz === effectiveProcessConfig.targetSize
        ? effectiveProcessConfig
        : { ...effectiveProcessConfig, targetSize: sz }
    },
    [effectiveProcessConfig, resolveActionTargetSize]
  )

  const resolveActionFrameCount = useCallback(
    (action: ActionType): number => {
      const rawMap = rawActionFrames[action]
      if (rawMap) {
        const first = Object.values(rawMap).find((arr) => arr && arr.length > 0)
        if (first && first.length !== config.actionFrameCount) {
          // Preserve custom trimmed frame counts if user picked non-standard count
          return first.length
        }
      }
      const bakedMap = bakedActions[action]
      if (bakedMap) {
        const firstBaked = Object.values(bakedMap).find((entry) => entry && entry.frames.length > 0)
        if (firstBaked && firstBaked.frames.length !== config.actionFrameCount) {
          return firstBaked.frames.length
        }
      }
      return config.actionFrameCount
    },
    [rawActionFrames, bakedActions, config.actionFrameCount]
  )

  const computeActionDirBakedHash = useCallback(
    (action: ActionType, dir: Direction8): string => {
      const targetSize = resolveActionTargetSize(action)
      const ovKeys = Object.keys(mergedManualOverrides[action]?.[dir] || {}).map(Number)
      return computeBakedProcessHash({
        processConfig: effectiveProcessConfig,
        canonicalBodyPx,
        targetSize,
        calibration: calibrations.actions?.[action]?.[dir] ?? null,
        offsets: actionOffsets[action]?.[dir],
        overrideKeys: ovKeys,
        matchAnchorColorDir: Boolean(effectiveProcessConfig.matchAnchorColorDirs?.[dir]),
      })
    },
    [
      resolveActionTargetSize,
      mergedManualOverrides,
      effectiveProcessConfig,
      canonicalBodyPx,
      calibrations.actions,
      actionOffsets,
    ]
  )

  const buildStaticActionFallback = useCallback(
    (palette: string[], fc: number, targetSize: number): ProcessedActionResult => {
      const blank = createPixelBuffer(targetSize, targetSize)
      const framesByDir = {} as Record<Direction8, PixelBuffer[]>
      for (const dir of DIRECTIONS_8) {
        const candidate = staticAnchors8Dir[dir] || staticAnchors8Dir.S
        const padded = candidate ? padAnchorFootAligned(candidate, targetSize) : blank
        framesByDir[dir] = Array.from({ length: fc }, () => padded)
      }
      return { framesByDir, palette, scaleClamped: false }
    },
    [staticAnchors8Dir]
  )

  const buildActionWithBakedCache = useCallback(
    (
      action: ActionType,
      actRawMap: Partial<Record<Direction8, PixelBuffer[]>>,
      actBakedMap: Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>,
      actProcessConfig: PixelProcessConfig,
      fc: number,
      paletteFallback: string[],
      preserveVerticalArc = false
    ): ProcessedActionResult => {
      const canonicalDirs: Direction8[] =
        config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]

      const hitMap: Partial<Record<Direction8, PixelBuffer[]>> = {}
      const missRawMap: Partial<Record<Direction8, PixelBuffer[]>> = {}

      for (const dir of canonicalDirs) {
        const expectedHash = computeActionDirBakedHash(action, dir)
        const cached = actBakedMap[dir]
        const hasPendingOv = Object.keys(pendingFrameOverrides).some((k) =>
          k.startsWith(`${action}:${dir}:`)
        )
        if (!hasPendingOv && cached && cached.hash === expectedHash && cached.frames.length === fc) {
          hitMap[dir] = cached.frames
        } else if (actRawMap[dir] && actRawMap[dir]!.length > 0) {
          missRawMap[dir] = actRawMap[dir]
        }
      }

      const missDirs = Object.keys(missRawMap) as Direction8[]
      if (missDirs.length === 0 && Object.keys(hitMap).length > 0) {
        const framesByDir = {} as Record<Direction8, PixelBuffer[]>
        const blank = createPixelBuffer(actProcessConfig.targetSize, actProcessConfig.targetSize)
        const hasBakedDir = new Set<Direction8>()
        for (const dir of DIRECTIONS_8) {
          const hit = hitMap[dir]
          if (hit) {
            framesByDir[dir] = hit
            hasBakedDir.add(dir)
          } else {
            const candidate = staticAnchors8Dir[dir] || staticAnchors8Dir.S
            const fallback = candidate
              ? padAnchorFootAligned(candidate, actProcessConfig.targetSize)
              : blank
            framesByDir[dir] = Array.from({ length: fc }, () => fallback)
          }
        }
        for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [
          Direction8,
          Direction8,
        ][]) {
          if (!hasBakedDir.has(srcDir)) continue
          const hasIndependent = hasBakedDir.has(targetDir)
          if (config.directionMode === 'mirror_5' || !hasIndependent) {
            framesByDir[targetDir] = framesByDir[srcDir].map((f) => mirrorHorizontal(f))
          }
        }
        return { framesByDir, palette: paletteFallback, scaleClamped: false }
      }

      if (missDirs.length === 0) {
        return buildStaticActionFallback(paletteFallback, fc, actProcessConfig.targetSize)
      }

      const computed = buildProcessed8DirAction({
        rawFramesByDir: actRawMap,
        directionMode: config.directionMode,
        frameCount: fc,
        processConfig: actProcessConfig,
        actionPreserveVerticalArc: preserveVerticalArc,
        fixedTargetBodyPx: canonicalBodyPx,
        fallbackAnchors: staticAnchors8Dir,
        calibrationsByDir: calibrations.actions?.[action],
        chromaHexByDir: actionChromaMap[action],
        skipMasterSheet: true,
        offsets: actionOffsets[action],
        manualOverrides: mergedManualOverrides[action],
      })
      return {
        framesByDir: computed.framesByDir,
        palette: computed.palette.length > 0 ? computed.palette : paletteFallback,
        scaleClamped: computed.scaleClamped,
      }
    },
    [
      config.directionMode,
      computeActionDirBakedHash,
      pendingFrameOverrides,
      staticAnchors8Dir,
      buildStaticActionFallback,
      canonicalBodyPx,
      calibrations.actions,
      actionChromaMap,
      actionOffsets,
      mergedManualOverrides,
    ]
  )

  // 3 core action pools (walk / idle / attack) — skipped completely on Steps ①/② (L-020 / L-026)
  const walkProcessConfig = useMemo<PixelProcessConfig>(
    () =>
      walkTargetSize === effectiveProcessConfig.targetSize
        ? effectiveProcessConfig
        : { ...effectiveProcessConfig, targetSize: walkTargetSize },
    [effectiveProcessConfig, walkTargetSize]
  )
  const idleProcessConfig = useMemo<PixelProcessConfig>(
    () =>
      idleTargetSize === effectiveProcessConfig.targetSize
        ? effectiveProcessConfig
        : { ...effectiveProcessConfig, targetSize: idleTargetSize },
    [effectiveProcessConfig, idleTargetSize]
  )
  const attackProcessConfig = useMemo<PixelProcessConfig>(
    () =>
      attackTargetSize === effectiveProcessConfig.targetSize
        ? effectiveProcessConfig
        : { ...effectiveProcessConfig, targetSize: attackTargetSize },
    [effectiveProcessConfig, attackTargetSize]
  )

  const processedWalk = useMemo(() => {
    const fc = resolveActionFrameCount('walk')
    if (!computeActions) {
      return buildStaticActionFallback([], fc, walkProcessConfig.targetSize)
    }
    return buildActionWithBakedCache(
      'walk',
      rawActionFrames.walk || {},
      bakedActions.walk || {},
      walkProcessConfig,
      fc,
      []
    )
  }, [
    computeActions,
    resolveActionFrameCount,
    buildStaticActionFallback,
    buildActionWithBakedCache,
    rawActionFrames.walk,
    bakedActions.walk,
    walkProcessConfig,
  ])

  const processedIdle = useMemo(() => {
    const fc = resolveActionFrameCount('idle')
    if (!computeActions) {
      return buildStaticActionFallback([], fc, idleProcessConfig.targetSize)
    }
    return buildActionWithBakedCache(
      'idle',
      rawActionFrames.idle || {},
      bakedActions.idle || {},
      idleProcessConfig,
      fc,
      processedWalk.palette
    )
  }, [
    computeActions,
    resolveActionFrameCount,
    buildStaticActionFallback,
    buildActionWithBakedCache,
    rawActionFrames.idle,
    bakedActions.idle,
    idleProcessConfig,
    processedWalk.palette,
  ])

  const processedAttack = useMemo(() => {
    const fc = resolveActionFrameCount('attack')
    if (!computeActions) {
      return buildStaticActionFallback([], fc, attackProcessConfig.targetSize)
    }
    return buildActionWithBakedCache(
      'attack',
      rawActionFrames.attack || {},
      bakedActions.attack || {},
      attackProcessConfig,
      fc,
      processedWalk.palette
    )
  }, [
    computeActions,
    resolveActionFrameCount,
    buildStaticActionFallback,
    buildActionWithBakedCache,
    rawActionFrames.attack,
    bakedActions.attack,
    attackProcessConfig,
    processedWalk.palette,
  ])

  const processedActiveAction = useMemo(() => {
    if (activeAction === 'walk') return processedWalk
    if (activeAction === 'idle') return processedIdle
    if (activeAction === 'attack') return processedAttack
    const fc = resolveActionFrameCount(activeAction)
    const cfg = resolveActionProcessConfig(activeAction)
    if (!computeActions) {
      return buildStaticActionFallback([], fc, cfg.targetSize)
    }
    const meta = motionCatalog.find((m) => m.id === activeAction)
    return buildActionWithBakedCache(
      activeAction,
      rawActionFrames[activeAction] || {},
      bakedActions[activeAction] || {},
      cfg,
      fc,
      processedWalk.palette,
      Boolean(meta?.preserveVerticalArc)
    )
  }, [
    computeActions,
    activeAction,
    processedWalk,
    processedIdle,
    processedAttack,
    resolveActionFrameCount,
    resolveActionProcessConfig,
    buildStaticActionFallback,
    motionCatalog,
    buildActionWithBakedCache,
    rawActionFrames,
    bakedActions,
  ])

  const activeActionFrameSize = useMemo(
    () => resolveActionTargetSize(activeAction),
    [resolveActionTargetSize, activeAction]
  )

  const resolveActionSourceMap = useCallback(
    (action: ActionType): Partial<Record<Direction8, PixelBuffer[]>> => {
      const rawMap = rawActionFrames[action]
      const bakedMap = bakedActions[action]
      const combined: Partial<Record<Direction8, PixelBuffer[]>> = {}
      for (const dir of DIRECTIONS_8) {
        if (rawMap?.[dir]?.length) combined[dir] = rawMap[dir]
        else if (bakedMap?.[dir]?.frames?.length) combined[dir] = bakedMap[dir]!.frames
      }
      return combined
    },
    [rawActionFrames, bakedActions]
  )

  const activeActionAnimatedDirs = useMemo(
    () => resolveAnimatedDirections(resolveActionSourceMap(activeAction), config.directionMode),
    [resolveActionSourceMap, activeAction, config.directionMode]
  )

  // Unified 3-state PlayableCharacterRuntime (for Step ⑤ PlayableCharacterCanvas & legacy bridges)
  const runtime = useMemo<PlayableCharacterRuntime>(() => {
    const makePool = (
      state: PreviewActionState,
      proc: ProcessedActionResult
    ): PlayableActionPool => ({
      framesByDir: proc.framesByDir,
      animatedDirs: resolveAnimatedDirections(
        resolveActionSourceMap(state),
        config.directionMode
      ),
      fps: actionFps[state] ?? CORE_STUDIO_ACTION_FPS[state],
    })
    const hasSprite = Boolean(
      rawMasterBuf ||
        bakedMaster ||
        Object.keys(staticAnchors8Dir).length > 0 ||
        (['walk', 'idle', 'attack'] as const).some(
          (s) =>
            Object.values(rawActionFrames[s] ?? {}).some((arr) => arr && arr.length > 0) ||
            Object.values(bakedActions[s] ?? {}).some((entry) => entry && entry.frames.length > 0)
        )
    )
    return {
      characterId: view?.id ?? null,
      name: characterName || view?.name || '角色',
      hasSprite,
      frameSize: effectiveProcessConfig.targetSize,
      frameCount: config.actionFrameCount,
      isHdSmooth: effectiveProcessConfig.outputMode === 'hd_smooth',
      footMarginPx: effectiveProcessConfig.footMarginPx,
      heightScale,
      canonicalBodyPx,
      worldMetrics,
      actionFrameSizes: {
        walk: walkProcessConfig.targetSize,
        idle: idleProcessConfig.targetSize,
        attack: attackProcessConfig.targetSize,
      },
      pools: {
        walk: makePool('walk', processedWalk),
        idle: makePool('idle', processedIdle),
        attack: makePool('attack', processedAttack),
      },
    }
  }, [
    view?.id,
    view?.name,
    characterName,
    rawMasterBuf,
    bakedMaster,
    staticAnchors8Dir,
    effectiveProcessConfig.targetSize,
    effectiveProcessConfig.outputMode,
    effectiveProcessConfig.footMarginPx,
    config.actionFrameCount,
    config.directionMode,
    heightScale,
    canonicalBodyPx,
    worldMetrics,
    walkProcessConfig.targetSize,
    idleProcessConfig.targetSize,
    attackProcessConfig.targetSize,
    processedWalk,
    processedIdle,
    processedAttack,
    rawActionFrames,
    bakedActions,
    actionFps,
  ])

  const buildActionForExport = useCallback(
    (action: ActionType, rawOverride?: Partial<Record<Direction8, PixelBuffer[]>>) => {
      const meta = motionCatalog.find((m) => m.id === action)
      const cfg = resolveActionProcessConfig(action)
      const rawMap = rawOverride ?? rawActionFrames[action] ?? {}
      const first = Object.values(rawMap).find((arr) => arr && arr.length > 0)
      const fc = first ? first.length : config.actionFrameCount
      const res = buildActionWithBakedCache(
        action,
        rawMap,
        bakedActions[action] || {},
        cfg,
        fc,
        processedWalk.palette,
        Boolean(meta?.preserveVerticalArc)
      )
      return {
        framesByDir: res.framesByDir,
        frameSize: cfg.targetSize,
        frameCount: fc,
        fps: actionFps[action] ?? meta?.recommendedFps ?? 10,
        loop: (meta?.loopMode ?? 'loop') === 'loop',
      }
    },
    [
      motionCatalog,
      resolveActionProcessConfig,
      rawActionFrames,
      config.actionFrameCount,
      buildActionWithBakedCache,
      bakedActions,
      processedWalk.palette,
      actionFps,
    ]
  )

  return {
    effectiveProcessConfig,
    worldMetrics,
    canonicalBodyPx,
    standardBodyPx,
    expectedMasterBakedHash,
    processedMaster,
    processedAnchors,
    staticAnchors8Dir,
    processedWalk,
    processedIdle,
    processedAttack,
    processedActiveAction,
    activeActionFrameSize,
    activeActionAnimatedDirs,
    runtime,
    computeActionDirBakedHash,
    buildActionForExport,
  }
}
