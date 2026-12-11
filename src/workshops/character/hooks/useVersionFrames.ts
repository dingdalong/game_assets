import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import {
  CANONICAL_5,
  computeBakedProcessHash,
  computeCanonicalBodyPx,
  DIRECTIONS_8,
  resolveActionCanvasScale,
  resolveWorldMetrics,
  type ActionType,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type Direction8,
  type FrameOffset,
  type MotionClipMeta,
  type PixelProcessConfig,
  type StylePack,
} from '@shared/types'
import type { CharacterView } from '@shared/character'
import type { PixelBuffer } from '@shared/pixelCore'
import { loadAndSliceUrlToBuffers, loadUrlToPixelBuffer } from '@/lib/pixelEngine'

/** Short GC time (10s) so decoded frame PixelBuffers are freed promptly when unused (L-026/L-027) */
export const VERSION_FRAME_GC_TIME_MS = 10_000

export interface VersionFrameSource {
  url: string
  kind: 'single' | 'strip'
  cols?: number
  rows?: number
  frameCount?: number
}

/**
 * Pure helper deciding whether a baked PNG cache can satisfy an asset without downloading
 * its multi-megabyte raw source image/strip.
 */
export function shouldUseBakedAsset(params: {
  bakedUrl?: string | null
  bakedProcessHash?: string | null
  expectedHash?: string | null
  preferRaw?: boolean
  bakedLoadFailed?: boolean
}): boolean {
  if (params.preferRaw || params.bakedLoadFailed) return false
  if (!params.bakedUrl || !params.bakedProcessHash) return false
  // Explicit `null` means baked cache is ineligible (e.g. pending un-flushed local frame override)
  if (params.expectedHash === null) return false
  if (params.expectedHash !== undefined && params.bakedProcessHash !== params.expectedHash) {
    return false
  }
  return true
}

/**
 * Compute expected baked process hashes for master and per-action direction strips before
 * mounting frame queries so valid baked hits skip downloading raw multi-MB PNGs.
 */
export function computeCharacterExpectedBakedHashes(params: {
  view: CharacterView | null
  config: CharacterConfig
  processConfig: PixelProcessConfig
  calibrations: CharacterCalibrationMap
  actionOffsets: Record<string, Partial<Record<Direction8, FrameOffset[]>>>
  pendingFrameOverrides?: Record<string, unknown>
  stylePack: StylePack | null
  motionCatalog: readonly MotionClipMeta[]
}): {
  expectedMasterBakedHash: string
  getExpectedActionDirBakedHash: (action: ActionType, dir: Direction8) => string | null
} {
  const {
    view,
    config,
    processConfig,
    calibrations,
    actionOffsets,
    pendingFrameOverrides = {},
    stylePack,
    motionCatalog,
  } = params

  const worldMetrics = resolveWorldMetrics(stylePack, processConfig.outputMode !== 'hd_smooth')
  const heightScale =
    typeof config.heightScale === 'number' && Number.isFinite(config.heightScale)
      ? Math.max(0.35, Math.min(2.0, config.heightScale))
      : 1.0
  const canonicalBodyPx = computeCanonicalBodyPx(processConfig.targetSize, worldMetrics, heightScale)
  const masterCal = calibrations.master || calibrations.anchors?.S || null

  const expectedMasterBakedHash = computeBakedProcessHash({
    processConfig,
    canonicalBodyPx,
    targetSize: processConfig.targetSize,
    calibration: masterCal,
  })

  const pendingKeys = Object.keys(pendingFrameOverrides)

  const getExpectedActionDirBakedHash = (action: ActionType, dir: Direction8): string | null => {
    const prefix = `${action}:${dir}:`
    if (pendingKeys.some((k) => k.startsWith(prefix))) {
      return null
    }
    const framing =
      action === 'walk' || action === 'idle'
        ? 'standard'
        : action === 'attack'
          ? 'wide_attack'
          : motionCatalog.find((m) => m.id === action)?.framingProfile
    const targetSize = Math.round(
      processConfig.targetSize * resolveActionCanvasScale(action, config.actionCanvasScales, framing)
    )
    const rawOverrideUrls = view?.actions?.[action]?.[dir]?.overrideUrls
    const ovKeys = rawOverrideUrls
      ? Object.entries(rawOverrideUrls)
          .filter(([, url]) => Boolean(url))
          .map(([idx]) => Number(idx))
          .filter((n) => Number.isInteger(n) && n >= 0)
      : []

    return computeBakedProcessHash({
      processConfig,
      canonicalBodyPx,
      targetSize,
      calibration: calibrations.actions?.[action]?.[dir] ?? null,
      offsets: actionOffsets[action]?.[dir],
      overrideKeys: ovKeys,
      matchAnchorColorDir: Boolean(processConfig.matchAnchorColorDirs?.[dir]),
    })
  }

  return { expectedMasterBakedHash, getExpectedActionDirBakedHash }
}

/**
 * Low-level React Query hook decoding one immutable versioned PNG / sprite strip into PixelBuffer(s).
 * - Sets short `gcTime: 10_000` & `structuralSharing: false` so large pixel buffers are never deep-diffed
 *   or retained indefinitely in memory (L-026 / L-027).
 * - Passes React Query's `signal` directly to `loadUrlToPixelBuffer` / `loadAndSliceUrlToBuffers`,
 *   auto-cancelling stale decodes under React `<StrictMode>` double mounts or fast switches.
 */
export function useVersionFrames(
  source: VersionFrameSource | null,
  versionId: string | null | undefined,
  enabled = true
) {
  return useQuery<PixelBuffer[]>({
    queryKey: ['character-frames', versionId ?? 'none', source?.url ?? 'none'],
    enabled: Boolean(enabled && source?.url && versionId),
    staleTime: Infinity,
    gcTime: VERSION_FRAME_GC_TIME_MS,
    structuralSharing: false,
    retry: 1,
    queryFn: async ({ signal }) => {
      if (!source) return []
      if (source.kind === 'strip') {
        const tiles = await loadAndSliceUrlToBuffers(
          source.url,
          Math.max(1, source.cols ?? source.frameCount ?? 1),
          Math.max(1, source.rows ?? 1),
          signal
        )
        return source.frameCount ? tiles.slice(0, source.frameCount) : tiles
      }
      const buf = await loadUrlToPixelBuffer(source.url, signal)
      return [buf]
    },
  })
}

export interface HydratedCharacterBuffers {
  rawMasterBuf: PixelBuffer | null
  rawAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawActionFrames: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>>
  actionManualOverrides: Partial<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  >
  bakedMaster: { hash: string; buffer: PixelBuffer } | null
  bakedAnchors: Partial<Record<Direction8, { hash: string; buffer: PixelBuffer }>>
  bakedActions: Partial<
    Record<ActionType, Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>>
  >
  /** Request on-demand loading of a secondary action (e.g. pressing J for attack or exporting) */
  requestAction: (action: ActionType) => void
  /** Load all remaining persisted actions on-demand for ZIP / Disk Sync export */
  loadAllActionsForExport: () => Promise<
    Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>>
  >
  isLoadingPrimary: boolean
}

/**
 * Lazy, memory-bounded frame loader for a server-backed `CharacterView`:
 * - Only mounts frame queries for master, active anchors, `activeAction`, and any explicitly
 *   requested secondary actions (clicking a tab, pressing `J` in playtest, or exporting).
 * - Skips downloading raw multi-MB master/strip PNGs whenever a valid baked PNG matches the
 *   current process hash (falling back to raw on hash mismatch, `preferRaw`, or load error).
 * - Resets `requestedActions` when switching `view?.id` so newly opened characters never
 *   eagerly pre-fetch heavy secondary strips from the previous character (L-026).
 */
export function useCharacterVersionBuffers(params: {
  view: CharacterView | null
  activeAction: ActionType
  /** When true (e.g. demo mode), skips network decoding because buffers are already provided in memory */
  skipNetwork?: boolean
  /** Optional additional actions to hydrate (e.g. playtest step mounts walk + idle on demand) */
  extraEnabledActions?: readonly ActionType[]
  /** When true, always decode raw strips instead of only baked PNGs (e.g. user opened Step ④ Refine) */
  preferRaw?: boolean
  /** Expected master baked hash; when matched and `!preferRaw`, skips downloading raw master PNG */
  expectedMasterBakedHash?: string | null
  /** Expected per-action direction baked hash resolver; returns `null` to force raw fallback */
  getExpectedActionDirBakedHash?: (action: ActionType, dir: Direction8) => string | null
}): HydratedCharacterBuffers {
  const {
    view,
    activeAction,
    skipNetwork = false,
    extraEnabledActions = [],
    preferRaw = false,
    expectedMasterBakedHash,
    getExpectedActionDirBakedHash,
  } = params

  const viewId = view?.id ?? null
  const [requestedState, setRequestedState] = useState<{
    viewId: string | null
    actions: Set<ActionType>
  }>(() => ({ viewId, actions: new Set() }))

  useEffect(() => {
    setRequestedState((prev) =>
      prev.viewId === viewId && prev.actions.size === 0
        ? prev
        : { viewId, actions: new Set() }
    )
  }, [viewId])

  const requestAction = useCallback(
    (action: ActionType) => {
      setRequestedState((prev) => {
        const base = prev.viewId === viewId ? prev.actions : new Set<ActionType>()
        if (prev.viewId === viewId && base.has(action)) return prev
        const next = new Set(base)
        next.add(action)
        return { viewId, actions: next }
      })
    },
    [viewId]
  )

  const activeRequestedActions =
    requestedState.viewId === viewId ? requestedState.actions : null

  const enabledActions = useMemo(() => {
    const set = new Set<ActionType>([activeAction])
    for (const a of extraEnabledActions) set.add(a)
    if (activeRequestedActions) {
      for (const a of activeRequestedActions) set.add(a)
    }
    return Array.from(set)
  }, [activeAction, extraEnabledActions, activeRequestedActions])

  // 1. Master portrait — fast-path baked PNG skips raw download unless mismatched/preferRaw/errored
  const canUseBakedMaster =
    !skipNetwork &&
    shouldUseBakedAsset({
      bakedUrl: view?.master?.bakedUrl,
      bakedProcessHash: view?.master?.bakedProcessHash,
      expectedHash: expectedMasterBakedHash,
      preferRaw,
    })

  const masterBakedQuery = useVersionFrames(
    canUseBakedMaster && view?.master?.bakedUrl
      ? { url: view.master.bakedUrl, kind: 'single' }
      : null,
    canUseBakedMaster && view?.master?.bakedProcessHash
      ? `${view.master.versionId}:baked:${view.master.bakedProcessHash}`
      : null,
    canUseBakedMaster
  )

  const needRawMaster =
    !skipNetwork && Boolean(view?.master) && (!canUseBakedMaster || masterBakedQuery.isError)

  const masterQuery = useVersionFrames(
    needRawMaster && view?.master ? { url: view.master.imageUrl, kind: 'single' } : null,
    view?.master?.versionId,
    needRawMaster
  )

  // 2. Canonical anchor raw buffers (5 or 8 depending on directionMode)
  const anchorEntries = useMemo(() => {
    if (!view || skipNetwork) return []
    const dirs: Direction8[] =
      view.config.directionMode === 'mirror_5'
        ? [...CANONICAL_5]
        : [...DIRECTIONS_8]
    const list: Array<{ dir: Direction8; versionId: string; url: string }> = []
    for (const dir of dirs) {
      const a = view.anchors[dir]
      if (a?.imageUrl) {
        list.push({ dir, versionId: a.versionId, url: a.imageUrl })
      }
    }
    return list
  }, [view, skipNetwork])

  const anchorQueries = useQueries({
    queries: anchorEntries.map((entry) => ({
      queryKey: ['character-frames', entry.versionId, entry.url],
      staleTime: Infinity,
      gcTime: VERSION_FRAME_GC_TIME_MS,
      structuralSharing: false as const,
      retry: 1,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const buf = await loadUrlToPixelBuffer(entry.url, signal)
        return [buf]
      },
    })),
  })

  // 3. Enabled action direction strips — baked fast-path skips raw strip download when hash matches
  const bakedActionStripEntries = useMemo(() => {
    if (!view || skipNetwork || preferRaw) return []
    const list: Array<{
      key: string
      action: ActionType
      dir: Direction8
      versionId: string
      url: string
      cols: number
      rows: number
      frameCount: number
      bakedHash: string
    }> = []
    for (const act of enabledActions) {
      const dirMap = view.actions[act]
      if (!dirMap) continue
      for (const dir of DIRECTIONS_8) {
        const strip = dirMap[dir]
        if (!strip) continue
        const expectedHash = getExpectedActionDirBakedHash?.(act, dir)
        if (
          shouldUseBakedAsset({
            bakedUrl: strip.bakedUrl,
            bakedProcessHash: strip.bakedProcessHash,
            expectedHash,
            preferRaw,
          }) &&
          strip.bakedUrl &&
          strip.bakedProcessHash
        ) {
          list.push({
            key: `${act}:${dir}`,
            action: act,
            dir,
            versionId: `${strip.versionId}:baked:${strip.bakedProcessHash}`,
            url: strip.bakedUrl,
            cols: strip.frameCount,
            rows: 1,
            frameCount: strip.frameCount,
            bakedHash: strip.bakedProcessHash,
          })
        }
      }
    }
    return list
  }, [view, skipNetwork, preferRaw, enabledActions, getExpectedActionDirBakedHash])

  const bakedActionStripQueries = useQueries({
    queries: bakedActionStripEntries.map((entry) => ({
      queryKey: ['character-frames', entry.versionId, entry.url],
      staleTime: Infinity,
      gcTime: VERSION_FRAME_GC_TIME_MS,
      structuralSharing: false as const,
      retry: 1,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const tiles = await loadAndSliceUrlToBuffers(
          entry.url,
          Math.max(1, entry.cols),
          Math.max(1, entry.rows),
          signal
        )
        return tiles.slice(0, entry.frameCount)
      },
    })),
  })

  const activeBakedKeys = useMemo(() => {
    const ok = new Set<string>()
    bakedActionStripEntries.forEach((entry, idx) => {
      if (!bakedActionStripQueries[idx]?.isError) {
        ok.add(entry.key)
      }
    })
    return ok
  }, [bakedActionStripEntries, bakedActionStripQueries])

  const rawActionStripEntries = useMemo(() => {
    if (!view || skipNetwork) return []
    const list: Array<{
      action: ActionType
      dir: Direction8
      versionId: string
      url: string
      cols: number
      rows: number
      frameCount: number
    }> = []
    for (const act of enabledActions) {
      const dirMap = view.actions[act]
      if (!dirMap) continue
      for (const dir of DIRECTIONS_8) {
        const strip = dirMap[dir]
        if (!strip) continue
        // Skip downloading raw multi-MB strip when a valid baked fast-path query covers it
        if (activeBakedKeys.has(`${act}:${dir}`)) continue
        list.push({
          action: act,
          dir,
          versionId: strip.versionId,
          url: strip.stripUrl,
          cols: strip.cols,
          rows: strip.rows,
          frameCount: strip.frameCount,
        })
      }
    }
    return list
  }, [view, skipNetwork, enabledActions, activeBakedKeys])

  const rawActionStripQueries = useQueries({
    queries: rawActionStripEntries.map((entry) => ({
      queryKey: ['character-frames', entry.versionId, entry.url],
      staleTime: Infinity,
      gcTime: VERSION_FRAME_GC_TIME_MS,
      structuralSharing: false as const,
      retry: 1,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const tiles = await loadAndSliceUrlToBuffers(
          entry.url,
          Math.max(1, entry.cols),
          Math.max(1, entry.rows),
          signal
        )
        return tiles.slice(0, entry.frameCount)
      },
    })),
  })

  // 4. Manual per-frame override PNGs for enabled actions (skip when baked already includes them)
  const overrideEntries = useMemo(() => {
    if (!view || skipNetwork) return []
    const list: Array<{
      action: ActionType
      dir: Direction8
      frameIdx: number
      versionId: string
      url: string
    }> = []
    for (const act of enabledActions) {
      const dirMap = view.actions[act]
      if (!dirMap) continue
      for (const dir of DIRECTIONS_8) {
        const strip = dirMap[dir]
        if (!strip?.overrideUrls) continue
        if (activeBakedKeys.has(`${act}:${dir}`)) continue
        for (const [idxStr, url] of Object.entries(strip.overrideUrls)) {
          const frameIdx = Number(idxStr)
          if (!Number.isInteger(frameIdx) || frameIdx < 0 || !url) continue
          list.push({
            action: act,
            dir,
            frameIdx,
            versionId: `${strip.versionId}:ov:${frameIdx}`,
            url,
          })
        }
      }
    }
    return list
  }, [view, skipNetwork, enabledActions, activeBakedKeys])

  const overrideQueries = useQueries({
    queries: overrideEntries.map((entry) => ({
      queryKey: ['character-frames', entry.versionId, entry.url],
      staleTime: Infinity,
      gcTime: VERSION_FRAME_GC_TIME_MS,
      structuralSharing: false as const,
      retry: 1,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const buf = await loadUrlToPixelBuffer(entry.url, signal)
        return [buf]
      },
    })),
  })

  // Assemble stable references
  const rawMasterBuf = masterQuery.data?.[0] ?? null
  const bakedMaster =
    masterBakedQuery.data?.[0] && view?.master?.bakedProcessHash
      ? { hash: view.master.bakedProcessHash, buffer: masterBakedQuery.data[0] }
      : null

  const rawAnchors = useMemo(() => {
    const out: Partial<Record<Direction8, PixelBuffer>> = {}
    anchorEntries.forEach((entry, idx) => {
      const buf = anchorQueries[idx]?.data?.[0]
      if (buf) out[entry.dir] = buf
    })
    return out
  }, [anchorEntries, anchorQueries])

  const bakedActions = useMemo(() => {
    const baked: Partial<
      Record<ActionType, Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>>
    > = {}
    bakedActionStripEntries.forEach((entry, idx) => {
      const frames = bakedActionStripQueries[idx]?.data
      if (!frames || frames.length === 0) return
      if (!baked[entry.action]) baked[entry.action] = {}
      baked[entry.action]![entry.dir] = { hash: entry.bakedHash, frames }
    })
    return baked
  }, [bakedActionStripEntries, bakedActionStripQueries])

  const rawActionFrames = useMemo(() => {
    const raw: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>> = {}
    rawActionStripEntries.forEach((entry, idx) => {
      const frames = rawActionStripQueries[idx]?.data
      if (!frames || frames.length === 0) return
      if (!raw[entry.action]) raw[entry.action] = {}
      raw[entry.action]![entry.dir] = frames
    })
    return raw
  }, [rawActionStripEntries, rawActionStripQueries])

  const actionManualOverrides = useMemo(() => {
    const out: Partial<
      Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
    > = {}
    overrideEntries.forEach((entry, idx) => {
      const buf = overrideQueries[idx]?.data?.[0]
      if (!buf) return
      if (!out[entry.action]) out[entry.action] = {}
      if (!out[entry.action]![entry.dir]) out[entry.action]![entry.dir] = {}
      out[entry.action]![entry.dir]![entry.frameIdx] = buf
    })
    return out
  }, [overrideEntries, overrideQueries])

  // On-demand loader used ONLY when clicking Export ZIP / Sync to Disk
  const loadAllActionsForExport = useCallback(async () => {
    const result: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>> = {
      ...rawActionFrames,
    }
    if (!view || skipNetwork) return result
    const tasks: Promise<void>[] = []
    for (const [act, dirMap] of Object.entries(view.actions || {})) {
      if (!dirMap) continue
      if (!result[act]) result[act] = { ...(rawActionFrames[act] || {}) }
      for (const dir of DIRECTIONS_8) {
        const strip = dirMap[dir]
        if (!strip || result[act]![dir]?.length) continue
        const expectedHash = getExpectedActionDirBakedHash?.(act, dir)
        const bakedEntry = bakedActions[act]?.[dir]
        if (
          !preferRaw &&
          bakedEntry &&
          bakedEntry.frames.length > 0 &&
          expectedHash !== null &&
          (expectedHash === undefined || bakedEntry.hash === expectedHash)
        ) {
          continue
        }
        tasks.push(
          loadAndSliceUrlToBuffers(strip.stripUrl, strip.cols, strip.rows)
            .then((tiles) => {
              result[act]![dir] = tiles.slice(0, strip.frameCount)
            })
            .catch(() => {})
        )
      }
    }
    await Promise.all(tasks)
    return result
  }, [view, skipNetwork, rawActionFrames, bakedActions, getExpectedActionDirBakedHash, preferRaw])

  const isLoadingPrimary =
    masterQuery.isLoading ||
    masterBakedQuery.isLoading ||
    anchorQueries.some((q) => q.isLoading) ||
    bakedActionStripQueries.some((q) => q.isLoading) ||
    rawActionStripQueries.some((q) => q.isLoading)

  return {
    rawMasterBuf,
    rawAnchors,
    rawActionFrames,
    actionManualOverrides,
    bakedMaster,
    bakedAnchors: {},
    bakedActions,
    requestAction,
    loadAllActionsForExport,
    isLoadingPrimary,
  }
}
