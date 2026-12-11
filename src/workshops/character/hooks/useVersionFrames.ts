import { useCallback, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { CANONICAL_5, DIRECTIONS_8, type ActionType, type Direction8 } from '@shared/types'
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
 * - Uses immutable version URLs (`versionId`) as query keys with `gcTime: 10_000` & `structuralSharing: false`.
 */
export function useCharacterVersionBuffers(params: {
  view: CharacterView | null
  activeAction: ActionType
  /** When true (e.g. demo mode), skips network decoding because buffers are already provided in memory */
  skipNetwork?: boolean
  /** Optional additional actions to hydrate (e.g. playtest step mounts walk + idle on demand) */
  extraEnabledActions?: readonly ActionType[]
  /** When true, always decode raw strips instead of only baked PNGs (e.g. user modified post-process or opened calibrator) */
  preferRaw?: boolean
}): HydratedCharacterBuffers {
  const {
    view,
    activeAction,
    skipNetwork = false,
    extraEnabledActions = [],
    preferRaw = false,
  } = params

  const [requestedActions, setRequestedActions] = useState<Set<ActionType>>(() => new Set())

  const requestAction = useCallback((action: ActionType) => {
    setRequestedActions((prev) => {
      if (prev.has(action)) return prev
      const next = new Set(prev)
      next.add(action)
      return next
    })
  }, [])

  const enabledActions = useMemo(() => {
    const set = new Set<ActionType>([activeAction])
    for (const a of extraEnabledActions) set.add(a)
    for (const a of requestedActions) set.add(a)
    return Array.from(set)
  }, [activeAction, extraEnabledActions, requestedActions])

  // 1. Master portrait raw buffer
  const masterQuery = useVersionFrames(
    view?.master && !skipNetwork
      ? { url: view.master.imageUrl, kind: 'single' }
      : null,
    view?.master?.versionId,
    !skipNetwork && Boolean(view?.master)
  )

  const masterBakedQuery = useVersionFrames(
    view?.master?.bakedUrl && view.master.bakedProcessHash && !preferRaw && !skipNetwork
      ? { url: view.master.bakedUrl, kind: 'single' }
      : null,
    view?.master?.bakedProcessHash
      ? `${view.master.versionId}:baked:${view.master.bakedProcessHash}`
      : null,
    !skipNetwork && !preferRaw && Boolean(view?.master?.bakedUrl && view?.master?.bakedProcessHash)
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

  // 3. Enabled action direction strip queries (ONLY activeAction + explicitly requested actions!)
  const actionStripEntries = useMemo(() => {
    if (!view || skipNetwork) return []
    const list: Array<{
      action: ActionType
      dir: Direction8
      versionId: string
      url: string
      cols: number
      rows: number
      frameCount: number
      isBaked: boolean
      bakedHash?: string
    }> = []
    for (const act of enabledActions) {
      const dirMap = view.actions[act]
      if (!dirMap) continue
      for (const dir of DIRECTIONS_8) {
        const strip = dirMap[dir]
        if (!strip) continue
        // Always load raw strip when preferRaw or no baked URL; otherwise also load baked for fast path
        if (strip.bakedUrl && strip.bakedProcessHash && !preferRaw) {
          list.push({
            action: act,
            dir,
            versionId: `${strip.versionId}:baked:${strip.bakedProcessHash}`,
            url: strip.bakedUrl,
            cols: strip.frameCount,
            rows: 1,
            frameCount: strip.frameCount,
            isBaked: true,
            bakedHash: strip.bakedProcessHash,
          })
        }
        list.push({
          action: act,
          dir,
          versionId: strip.versionId,
          url: strip.stripUrl,
          cols: strip.cols,
          rows: strip.rows,
          frameCount: strip.frameCount,
          isBaked: false,
        })
      }
    }
    return list
  }, [view, skipNetwork, enabledActions, preferRaw])

  const actionStripQueries = useQueries({
    queries: actionStripEntries.map((entry) => ({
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

  // 4. Manual per-frame override PNGs for enabled actions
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
  }, [view, skipNetwork, enabledActions])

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

  const { rawActionFrames, bakedActions } = useMemo(() => {
    const raw: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>> = {}
    const baked: Partial<
      Record<ActionType, Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>>
    > = {}
    actionStripEntries.forEach((entry, idx) => {
      const frames = actionStripQueries[idx]?.data
      if (!frames || frames.length === 0) return
      if (entry.isBaked && entry.bakedHash) {
        if (!baked[entry.action]) baked[entry.action] = {}
        baked[entry.action]![entry.dir] = { hash: entry.bakedHash, frames }
      } else {
        if (!raw[entry.action]) raw[entry.action] = {}
        raw[entry.action]![entry.dir] = frames
      }
    })
    return { rawActionFrames: raw, bakedActions: baked }
  }, [actionStripEntries, actionStripQueries])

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
  }, [view, skipNetwork, rawActionFrames])

  const isLoadingPrimary =
    masterQuery.isLoading ||
    anchorQueries.some((q) => q.isLoading) ||
    actionStripQueries.some((q) => q.isLoading)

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
