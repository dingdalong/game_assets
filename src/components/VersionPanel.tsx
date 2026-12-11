import { useMemo, useState } from 'react'
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Film,
  History,
  Layers,
  Loader2,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  type AssetChromaSource,
  type Direction8,
  type VersionEntry,
  type VersionMeta,
  type WalkEngineMode,
} from '@shared/types'
import type { CharacterVersionInfo } from '@shared/character'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime, formatRelativeTime } from '@/lib/format'
import { cn } from '@/lib/utils'

/**
 * Structural version item directly compatible with both `VersionEntry` (`@shared/types`)
 * and `CharacterVersionInfo` (`@shared/character`), plus any future workshop version DTO.
 */
export interface VersionPanelEntry {
  id: string
  slot: string
  /** Monotonic version number (`VersionEntry.number` / `CharacterVersionInfo.number`) */
  number?: number
  /** Legacy alias for version number */
  versionNumber?: number
  label: string
  createdAt: string
  starred?: boolean
  isActive?: boolean
  isBatch?: boolean
  jobId?: string
  /** Optional preview or main image URL (immutable asset URL or data URL) */
  previewUrl?: string | null
  imageUrl?: string | null
  /** Optional direct chromaSource (also falls back to `meta.chromaSource`) */
  chromaSource?: AssetChromaSource | null
  /** Top-level metadata fields from `CharacterVersionInfo` */
  hasVideo?: boolean
  videoUrl?: string
  walkEngine?: WalkEngineMode
  videoResolution?: string
  bakedUrl?: string
  bakedProcessHash?: string
  directions?: readonly Direction8[]
  /** Batch member map (`slot -> versionId`) when this entry represents a batch */
  members?: Record<string, string>
  /** Optional extra short tags */
  badges?: readonly string[]
  /** Optional structured metadata from `VersionEntry` */
  meta?: VersionMeta
}

// Compile-time structural compatibility guarantees
type _AssertVersionEntryCompat = VersionEntry extends VersionPanelEntry ? true : never
type _AssertCharacterVersionCompat = CharacterVersionInfo extends VersionPanelEntry ? true : never
const _compatCheck: readonly [_AssertVersionEntryCompat, _AssertCharacterVersionCompat] = [true, true]
void _compatCheck

export interface VersionPanelProps<T extends VersionPanelEntry = VersionPanelEntry> {
  /** Version entries across one or more slots (newest first within each slot) */
  entries: readonly T[]
  /** Optional map of `slot -> activeVersionId` (also respects `entry.isActive`) */
  activeBySlot?: Readonly<Record<string, string | undefined>>
  /** Optional custom slot name formatter */
  formatSlotLabel?: (slot: string) => string
  /** Initial slot filter (`'all'`, `'batches'`, or a specific slot key) */
  defaultFilter?: string
  /** Disable all state-mutating buttons (e.g. while a job is running or read-only) */
  disabled?: boolean
  disabledReason?: string
  onActivate: (entry: T) => void | Promise<void>
  onToggleStar?: (entry: T, nextStarred: boolean) => void | Promise<void>
  onDelete?: (entry: T) => void | Promise<void>
  emptyText?: string
  className?: string
}

export interface VersionQuickPopoverProps<T extends VersionPanelEntry = VersionPanelEntry> {
  /** Versions for a single slot (e.g. `anchor:E` or `action:walk:E`), newest first */
  entries: readonly T[]
  /** Currently active version ID in this slot */
  activeVersionId?: string | null
  /** Trigger button label prefix (default: '版本') */
  triggerLabel?: string
  /** Title displayed inside popover header */
  panelTitle?: string
  /** Ultra-compact trigger for dense direction matrix rows */
  compact?: boolean
  align?: 'start' | 'center' | 'end'
  /** Show 1-click A/B switch button beside the trigger when >= 2 versions exist */
  showQuickCompare?: boolean
  quickCompareLabel?: string
  disabled?: boolean
  onActivate: (entry: T) => void | Promise<void>
  onToggleStar?: (entry: T, nextStarred: boolean) => void | Promise<void>
  onDelete?: (entry: T) => void | Promise<void>
  className?: string
}

export function resolveVersionNumber(entry: VersionPanelEntry): number | undefined {
  if (typeof entry.number === 'number') return entry.number
  if (typeof entry.versionNumber === 'number') return entry.versionNumber
  return undefined
}

export function resolveVersionChromaSource(entry: VersionPanelEntry): AssetChromaSource | null {
  const raw = entry.chromaSource ?? entry.meta?.chromaSource
  if (
    raw === '#FF00FF' ||
    raw === '#00FF00' ||
    raw === '#00FFFF' ||
    raw === 'transparent'
  ) {
    return raw
  }
  return null
}

function isBatchEntry(entry: VersionPanelEntry): boolean {
  if (entry.isBatch !== undefined) return entry.isBatch
  return Boolean(entry.members && Object.keys(entry.members).length > 0)
}

export function formatDefaultSlotLabel(slot: string): string {
  if (slot === 'master') return '正面定妆'
  if (slot === 'anchors') return '8 向锚点批次'
  if (slot === 'layers') return '场景分层批次'
  if (slot === 'tile') return '无缝地砖'
  if (slot === 'base') return '主资产'
  if (slot === 'image') return '资产图'

  if (slot.startsWith('anchor:')) {
    return `锚点 · ${slot.slice('anchor:'.length)}`
  }
  if (slot.startsWith('actions:')) {
    const act = slot.slice('actions:'.length)
    return `动作批次 · ${ACTION_LABELS_ZH[act] ?? act}`
  }
  if (slot.startsWith('action:')) {
    const parts = slot.slice('action:'.length).split(':')
    const act = parts[0] ?? ''
    const dir = parts[1]
    const actLabel = ACTION_LABELS_ZH[act] ?? act
    return dir ? `动作 · ${actLabel} · ${dir}` : `动作 · ${actLabel}`
  }
  if (slot.startsWith('variant:')) {
    return `差分 · ${slot.slice('variant:'.length)}`
  }
  if (slot.startsWith('layer:')) {
    return `图层 · ${slot.slice('layer:'.length)}`
  }
  if (slot.startsWith('relight:')) {
    return `重光照 · ${slot.slice('relight:'.length)}`
  }
  if (slot.startsWith('autotile:')) {
    return `自动砖 · ${slot.slice('autotile:'.length)}`
  }
  if (slot.startsWith('benchmark:')) {
    return `风格试样 · ${slot.slice('benchmark:'.length)}`
  }
  return slot
}

function slotSortRank(slot: string): number {
  if (slot === 'master') return 0
  if (slot === 'anchors') return 1
  if (slot.startsWith('anchor:')) return 2
  if (slot.startsWith('actions:')) return 3
  if (slot.startsWith('action:')) return 4
  if (slot.startsWith('variant:')) return 5
  if (slot === 'layers') return 6
  if (slot.startsWith('layer:')) return 7
  return 10
}

function ChromaSwatch({ chroma }: { chroma: AssetChromaSource }) {
  const meta: Record<AssetChromaSource, { label: string; bg?: string; checker?: boolean }> = {
    '#FF00FF': { label: '底色：洋红 #FF00FF', bg: '#FF00FF' },
    '#00FF00': { label: '底色：绿幕 #00FF00', bg: '#00FF00' },
    '#00FFFF': { label: '底色：青幕 #00FFFF', bg: '#00FFFF' },
    transparent: { label: '底色：原生透明 Alpha', checker: true },
  }
  const info = meta[chroma]

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={info.label}
          className={cn(
            'inline-flex size-3 shrink-0 rounded-[3px] border border-white/25 shadow-xs',
            info.checker && 'pixel-checker-sm'
          )}
          style={info.bg ? { backgroundColor: info.bg } : undefined}
        />
      </TooltipTrigger>
      <TooltipContent side="top">{info.label}</TooltipContent>
    </Tooltip>
  )
}

interface VersionRowCardProps<T extends VersionPanelEntry = VersionPanelEntry> {
  entry: T
  isActive: boolean
  compact?: boolean
  disabled?: boolean
  workingKey: string | null
  confirmingDeleteId: string | null
  onRequestDeleteConfirm: (id: string | null) => void
  onActivate: (entry: T) => Promise<void>
  onToggleStar?: (entry: T, nextStarred: boolean) => Promise<void>
  onDelete?: (entry: T) => Promise<void>
}

function VersionRowCard<T extends VersionPanelEntry>({
  entry,
  isActive,
  compact = false,
  disabled = false,
  workingKey,
  confirmingDeleteId,
  onRequestDeleteConfirm,
  onActivate,
  onToggleStar,
  onDelete,
}: VersionRowCardProps<T>) {
  const verNum = resolveVersionNumber(entry)
  const chroma = resolveVersionChromaSource(entry)
  const batch = isBatchEntry(entry)
  const memberCount = entry.members ? Object.keys(entry.members).length : 0
  const starred = Boolean(entry.starred)
  const thumbUrl = entry.previewUrl || entry.imageUrl || null
  const hasVideo = Boolean(entry.hasVideo || entry.videoUrl || entry.meta?.hasVideo)
  const hasBaked = Boolean(
    entry.bakedUrl || entry.bakedProcessHash || entry.meta?.baked?.processHash
  )
  const walkEngine = entry.walkEngine ?? entry.meta?.walkEngine
  const engineBadge =
    walkEngine === 'video_omni'
      ? { text: 'AI 视频', cls: 'border-cyan-500/30 bg-cyan-500/15 text-cyan-200' }
      : walkEngine === 'nb3_mocap_strip'
        ? { text: 'NB3 动捕', cls: 'border-violet-500/30 bg-violet-500/15 text-violet-200' }
        : walkEngine === 'keyframe_image'
          ? { text: 'AI 静图', cls: 'border-sky-500/30 bg-sky-500/15 text-sky-200' }
          : null
  const dirCount = entry.directions?.length ?? 0
  const isWorking = workingKey !== null
  const isActivatingThis = workingKey === `activate:${entry.id}`
  const isDeletingThis = workingKey === `delete:${entry.id}`
  const isConfirmingDelete = confirmingDeleteId === entry.id

  const deleteBlockReason = isActive
    ? '当前生效版本不可删除'
    : starred
      ? '已星标保护，请先取消星标后再删除'
      : null

  return (
    <div
      className={cn(
        'rounded-lg border transition-colors',
        compact ? 'p-2' : 'p-2.5',
        isActive
          ? 'border-emerald-400/50 bg-emerald-950/20 ring-1 ring-emerald-400/15'
          : starred
            ? 'border-amber-400/40 bg-amber-950/12'
            : 'border-slate-800/90 bg-[#0D111A] hover:border-slate-700'
      )}
    >
      <div className="flex items-start gap-2.5">
        {thumbUrl && (
          <img
            src={thumbUrl}
            alt={entry.label}
            loading="lazy"
            className={cn(
              'shrink-0 rounded-md border border-slate-700/80 object-contain pixel-checker-sm',
              compact ? 'size-10' : 'size-11'
            )}
          />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              {verNum !== undefined && (
                <span
                  className={cn(
                    'shrink-0 rounded px-1 py-0.5 font-mono text-[10px] leading-none font-bold tabular-nums',
                    isActive
                      ? 'bg-emerald-500/25 text-emerald-200'
                      : 'bg-slate-800 text-slate-300'
                  )}
                >
                  v{verNum}
                </span>
              )}
              <span className="truncate text-[11px] leading-snug font-semibold text-slate-100">
                {entry.label}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {chroma && <ChromaSwatch chroma={chroma} />}
              {starred && (
                <Star
                  className="size-3 fill-amber-400 text-amber-400"
                  aria-label="已星标保护"
                />
              )}
            </div>
          </div>

          {/* Metadata & badges */}
          <div className="mt-1 flex flex-wrap items-center gap-1 font-mono text-[10px]">
            {batch && (
              <span className="inline-flex items-center gap-0.5 rounded border border-indigo-500/35 bg-indigo-500/15 px-1 py-0.5 text-indigo-200 tabular-nums">
                <Layers className="size-2.5" aria-hidden="true" />
                批次{memberCount > 0 ? ` · ${memberCount} 项` : ''}
              </span>
            )}
            {engineBadge && (
              <span className={cn('rounded border px-1 py-0.5 leading-none', engineBadge.cls)}>
                {engineBadge.text}
              </span>
            )}
            {dirCount > 1 && !batch && (
              <span className="rounded border border-slate-700 bg-slate-800/90 px-1 py-0.5 text-slate-200 tabular-nums">
                {dirCount} 向
              </span>
            )}
            {hasVideo && (
              <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/30 bg-emerald-500/12 px-1 py-0.5 text-emerald-300">
                <Film className="size-2.5" aria-hidden="true" />
                视频
              </span>
            )}
            {hasBaked && (
              <span
                title="已缓存后期透明成品"
                className="inline-flex items-center gap-0.5 rounded border border-cyan-500/25 bg-cyan-500/10 px-1 py-0.5 text-cyan-300"
              >
                <Sparkles className="size-2.5" aria-hidden="true" />
                已烘焙
              </span>
            )}
            {entry.badges?.map((b, idx) => (
              <span
                key={`${b}-${idx}`}
                className="rounded border border-slate-700/80 bg-slate-800/80 px-1 py-0.5 text-slate-300"
              >
                {b}
              </span>
            ))}
          </div>

          <div
            title={formatDateTime(entry.createdAt)}
            className="mt-1 font-mono text-[10px] text-slate-500 tabular-nums"
          >
            {formatRelativeTime(entry.createdAt)} · {formatDateTime(entry.createdAt)}
          </div>
        </div>
      </div>

      {/* Action footer */}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 border-t border-slate-800/80 pt-1.5">
        {onToggleStar && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                disabled={disabled || isWorking}
                onClick={() => void onToggleStar(entry, !starred)}
                aria-label={starred ? '取消星标保护' : '星标保护此版本'}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                  starred
                    ? 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                    : 'border-slate-700/80 bg-[#111622] text-slate-400 hover:border-amber-400/40 hover:text-amber-200'
                )}
              >
                <Star
                  className={cn('size-2.5', starred && 'fill-amber-400 text-amber-400')}
                  aria-hidden="true"
                />
                <span>{starred ? '已保护' : '星标'}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">
              {starred ? '取消星标（恢复自动淘汰）' : '星标保护（不会被自动淘汰或误删）'}
            </TooltipContent>
          </Tooltip>
        )}

        {onDelete &&
          (deleteBlockReason ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0} className="inline-flex cursor-not-allowed">
                  <button
                    type="button"
                    disabled
                    aria-label={deleteBlockReason}
                    className="pointer-events-none inline-flex items-center rounded border border-slate-800/80 bg-[#111622] p-1 text-slate-600 opacity-60"
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{deleteBlockReason}</TooltipContent>
            </Tooltip>
          ) : isConfirmingDelete ? (
            <div className="inline-flex items-center gap-1 rounded border border-rose-500/45 bg-rose-500/12 px-1.5 py-0.5">
              <button
                type="button"
                disabled={disabled || isWorking}
                onClick={() => void onDelete(entry)}
                className="inline-flex cursor-pointer items-center gap-1 text-[10px] font-semibold text-rose-200 hover:text-white disabled:opacity-45"
              >
                {isDeletingThis && <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />}
                <span>确认删除</span>
              </button>
              <button
                type="button"
                disabled={isDeletingThis}
                onClick={() => onRequestDeleteConfirm(null)}
                aria-label="取消删除"
                className="cursor-pointer rounded p-0.5 text-slate-400 hover:text-white"
              >
                <X className="size-2.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={disabled || isWorking}
              onClick={() => onRequestDeleteConfirm(entry.id)}
              title="删除该版本"
              aria-label={`删除版本 ${entry.label}`}
              className="inline-flex cursor-pointer items-center rounded border border-slate-800 bg-[#111622] p-1 text-slate-400 transition-colors hover:border-rose-500/45 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Trash2 className="size-3" aria-hidden="true" />
            </button>
          ))}

        {isActive ? (
          <Badge variant="success" className="h-5 gap-1 px-2 py-0 text-[10px]">
            <Check className="size-3" aria-hidden="true" />
            <span>当前生效</span>
          </Badge>
        ) : (
          <button
            type="button"
            disabled={disabled || isWorking}
            onClick={() => void onActivate(entry)}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-400/45 bg-cyan-500/16 px-2 py-0.5 text-[10px] font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/28 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isActivatingThis ? (
              <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="size-2.5" aria-hidden="true" />
            )}
            <span>切换生效</span>
          </button>
        )}
      </div>
    </div>
  )
}

export function VersionPanel<T extends VersionPanelEntry = VersionPanelEntry>({
  entries,
  activeBySlot,
  formatSlotLabel = formatDefaultSlotLabel,
  defaultFilter = 'all',
  disabled = false,
  disabledReason,
  onActivate,
  onToggleStar,
  onDelete,
  emptyText = '暂无版本记录。生成或修改资产后会自动保留独立版本，切换版本仅移动指针不会丢失原文件。',
  className,
}: VersionPanelProps<T>) {
  const [slotFilter, setSlotFilter] = useState<string>(defaultFilter)
  const [workingKey, setWorkingKey] = useState<string | null>(null)
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null)

  const groupedSlots = useMemo(() => {
    const map = new Map<string, T[]>()
    for (const entry of entries) {
      const list = map.get(entry.slot)
      if (list) {
        list.push(entry)
      } else {
        map.set(entry.slot, [entry])
      }
    }
    const groups = Array.from(map.entries()).map(([slot, list]) => {
      const sorted = [...list].sort((a, b) => {
        const na = resolveVersionNumber(a)
        const nb = resolveVersionNumber(b)
        if (na !== undefined && nb !== undefined && na !== nb) return nb - na
        return b.createdAt.localeCompare(a.createdAt)
      })
      const hasBatch = sorted.some(isBatchEntry)
      return { slot, label: formatSlotLabel(slot), entries: sorted, hasBatch }
    })
    groups.sort((a, b) => {
      const rankDiff = slotSortRank(a.slot) - slotSortRank(b.slot)
      if (rankDiff !== 0) return rankDiff
      return a.slot.localeCompare(b.slot)
    })
    return groups
  }, [entries, formatSlotLabel])

  const hasAnyBatch = useMemo(() => entries.some(isBatchEntry), [entries])

  const visibleGroups = useMemo(() => {
    if (slotFilter === 'all') return groupedSlots
    if (slotFilter === 'batches') {
      return groupedSlots.filter((g) => g.hasBatch)
    }
    return groupedSlots.filter((g) => g.slot === slotFilter)
  }, [groupedSlots, slotFilter])

  const runMutation = async (key: string, fn: () => void | Promise<void>) => {
    if (disabled || workingKey) return
    setWorkingKey(key)
    try {
      await fn()
    } finally {
      setWorkingKey(null)
    }
  }

  const handleActivate = (entry: T) =>
    runMutation(`activate:${entry.id}`, async () => {
      setConfirmingDeleteId(null)
      await onActivate(entry)
    })

  const handleStar = (entry: T, nextStarred: boolean) =>
    runMutation(`star:${entry.id}`, async () => {
      if (!onToggleStar) return
      await onToggleStar(entry, nextStarred)
    })

  const handleDelete = (entry: T) =>
    runMutation(`delete:${entry.id}`, async () => {
      if (!onDelete) return
      await onDelete(entry)
      setConfirmingDeleteId(null)
    })

  if (entries.length === 0) {
    return (
      <div
        className={cn(
          'rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 p-4 text-center text-xs leading-relaxed text-slate-500',
          className
        )}
      >
        <History className="mx-auto mb-2 size-5 text-slate-600" aria-hidden="true" />
        <p>{emptyText}</p>
      </div>
    )
  }

  return (
    <div className={cn('space-y-3', className)}>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <History className="size-3.5 text-indigo-300" aria-hidden="true" />
            <span>版本与批次</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
              {entries.length}
            </span>
          </div>
          {disabled && disabledReason && (
            <span className="truncate text-[10px] text-amber-300">{disabledReason}</span>
          )}
        </div>
        <p className="text-[10px] leading-relaxed text-slate-400">
          切换版本仅移动「当前生效」指针，不会覆盖原文件；星标版本受保护不会被自动淘汰。
        </p>
      </div>

      {/* Slot filter bar when multiple slots exist */}
      {groupedSlots.length > 1 && (
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setSlotFilter('all')}
            className={cn(
              'cursor-pointer rounded-md border px-2 py-0.5 text-[10px] font-medium transition-colors',
              slotFilter === 'all'
                ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-100'
                : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
            )}
          >
            全部 ({entries.length})
          </button>

          {hasAnyBatch && (
            <button
              type="button"
              onClick={() => setSlotFilter('batches')}
              className={cn(
                'cursor-pointer rounded-md border px-2 py-0.5 text-[10px] font-medium transition-colors',
                slotFilter === 'batches'
                  ? 'border-indigo-400/50 bg-indigo-500/15 text-indigo-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
              )}
            >
              仅批次
            </button>
          )}

          {groupedSlots.map((group) => (
            <button
              key={group.slot}
              type="button"
              onClick={() => setSlotFilter(group.slot)}
              className={cn(
                'cursor-pointer rounded-md border px-2 py-0.5 text-[10px] font-medium transition-colors',
                slotFilter === group.slot
                  ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
              )}
            >
              {group.label} ({group.entries.length})
            </button>
          ))}
        </div>
      )}

      {/* Grouped slot lists */}
      <div className="space-y-3.5">
        {visibleGroups.map((group) => {
          const activeId = activeBySlot?.[group.slot]
          const activeEntry = group.entries.find(
            (e) => e.isActive || (activeId !== undefined && e.id === activeId)
          )
          const activeVer = activeEntry ? resolveVersionNumber(activeEntry) : undefined

          return (
            <section key={group.slot} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <span className="truncate text-[11px] font-semibold text-slate-300">
                  {group.label}
                </span>
                <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-slate-500 tabular-nums">
                  {activeVer !== undefined && (
                    <span className="text-emerald-300/90">当前 v{activeVer}</span>
                  )}
                  <span>{group.entries.length} 版</span>
                </div>
              </div>

              <div className="space-y-1.5">
                {group.entries.map((entry) => {
                  const isActive = Boolean(
                    entry.isActive || (activeId !== undefined && entry.id === activeId)
                  )
                  return (
                    <VersionRowCard
                      key={entry.id}
                      entry={entry}
                      isActive={isActive}
                      disabled={disabled}
                      workingKey={workingKey}
                      confirmingDeleteId={confirmingDeleteId}
                      onRequestDeleteConfirm={setConfirmingDeleteId}
                      onActivate={handleActivate}
                      onToggleStar={onToggleStar ? handleStar : undefined}
                      onDelete={onDelete ? handleDelete : undefined}
                    />
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Lightweight popover for quick version switching on direction rows, anchor tiles,
 * or compact stage headers. Powered by shadcn Popover (replaces legacy VersionPickerPopover).
 */
export function VersionQuickPopover<T extends VersionPanelEntry = VersionPanelEntry>({
  entries,
  activeVersionId = null,
  triggerLabel = '版本',
  panelTitle = '切换版本',
  compact = false,
  align = 'end',
  showQuickCompare = false,
  quickCompareLabel = '切上一版',
  disabled = false,
  onActivate,
  onToggleStar,
  onDelete,
  className,
}: VersionQuickPopoverProps<T>) {
  const [open, setOpen] = useState(false)
  const [workingKey, setWorkingKey] = useState<string | null>(null)
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null)

  const sortedEntries = useMemo(() => {
    return [...entries].sort((a, b) => {
      const na = resolveVersionNumber(a)
      const nb = resolveVersionNumber(b)
      if (na !== undefined && nb !== undefined && na !== nb) return nb - na
      return b.createdAt.localeCompare(a.createdAt)
    })
  }, [entries])

  if (sortedEntries.length === 0) return null

  const activeEntry =
    sortedEntries.find((e) => e.isActive || (activeVersionId && e.id === activeVersionId)) ?? null
  const effectiveActiveId = activeEntry?.id ?? activeVersionId
  const quickTarget = sortedEntries.find((e) => e.id !== effectiveActiveId) ?? null
  const activeVer = activeEntry ? resolveVersionNumber(activeEntry) : undefined

  const runMutation = async (key: string, fn: () => void | Promise<void>) => {
    if (disabled || workingKey) return
    setWorkingKey(key)
    try {
      await fn()
    } finally {
      setWorkingKey(null)
    }
  }

  const handleActivate = (entry: T) =>
    runMutation(`activate:${entry.id}`, async () => {
      setConfirmingDeleteId(null)
      await onActivate(entry)
      setOpen(false)
    })

  const handleStar = (entry: T, nextStarred: boolean) =>
    runMutation(`star:${entry.id}`, async () => {
      if (!onToggleStar) return
      await onToggleStar(entry, nextStarred)
    })

  const handleDelete = (entry: T) =>
    runMutation(`delete:${entry.id}`, async () => {
      if (!onDelete) return
      await onDelete(entry)
      setConfirmingDeleteId(null)
    })

  const isQuickBusy = Boolean(quickTarget && workingKey === `activate:${quickTarget.id}`)

  return (
    <div className={cn('inline-flex shrink-0 items-center gap-1', className)}>
      {showQuickCompare && !compact && quickTarget && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled || Boolean(workingKey)}
          onClick={() => void handleActivate(quickTarget)}
          title={`一键切换至 ${resolveVersionNumber(quickTarget) ? `v${resolveVersionNumber(quickTarget)} ` : ''}「${quickTarget.label}」`}
          className="border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
        >
          {isQuickBusy ? (
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          ) : (
            <ArrowLeftRight className="size-3" aria-hidden="true" />
          )}
          <span>{quickCompareLabel}</span>
        </Button>
      )}

      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setConfirmingDeleteId(null)
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            title={`切换「${panelTitle}」版本（共 ${sortedEntries.length} 版）`}
            className={cn(
              'inline-flex shrink-0 cursor-pointer items-center font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
              compact
                ? 'gap-0.5 rounded border border-indigo-400/35 bg-indigo-500/12 px-1.5 py-0.5 text-[10px] text-indigo-200 hover:border-indigo-400/60 hover:bg-indigo-500/22'
                : 'gap-1 rounded-md border border-indigo-400/40 bg-indigo-500/12 px-2 py-1 text-xs text-indigo-100 hover:border-indigo-400/65 hover:bg-indigo-500/20'
            )}
          >
            <History
              className={compact ? 'size-2.5 text-indigo-300' : 'size-3.5 text-indigo-300'}
              aria-hidden="true"
            />
            <span className="tabular-nums">
              {compact
                ? activeVer !== undefined
                  ? `v${activeVer} (${sortedEntries.length})`
                  : `${triggerLabel} (${sortedEntries.length})`
                : `${triggerLabel}${activeVer !== undefined ? ` v${activeVer}` : ''} (${sortedEntries.length})`}
            </span>
            {!compact && <ChevronDown className="size-3 opacity-75" aria-hidden="true" />}
          </button>
        </PopoverTrigger>

        <PopoverContent
          align={align}
          className="w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden border-slate-700/90 bg-[#111622] p-0 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-[#0D111A] px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-white">
              <History className="size-3.5 shrink-0 text-indigo-300" aria-hidden="true" />
              <span className="truncate">{panelTitle}</span>
              <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[10px] leading-none text-indigo-200 tabular-nums">
                {sortedEntries.length}
              </span>
            </div>
            <span className="shrink-0 text-[10px] text-slate-500">切换不新增版本</span>
          </div>

          <ScrollArea className="max-h-72">
            <div className="space-y-1.5 p-2.5">
              {sortedEntries.map((entry) => {
                const isActive = Boolean(
                  entry.isActive || (effectiveActiveId && entry.id === effectiveActiveId)
                )
                return (
                  <VersionRowCard
                    key={entry.id}
                    entry={entry}
                    isActive={isActive}
                    compact
                    disabled={disabled}
                    workingKey={workingKey}
                    confirmingDeleteId={confirmingDeleteId}
                    onRequestDeleteConfirm={setConfirmingDeleteId}
                    onActivate={handleActivate}
                    onToggleStar={onToggleStar ? handleStar : undefined}
                    onDelete={onDelete ? handleDelete : undefined}
                  />
                )
              })}
            </div>
          </ScrollArea>
        </PopoverContent>
      </Popover>
    </div>
  )
}
