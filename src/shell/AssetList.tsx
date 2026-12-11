import { useMemo, useState, type ReactNode } from 'react'
import {
  Image as ImageIcon,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { ResolvedStep } from '@shared/pipelines'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatRelativeTime } from '@/lib/format'
import { cn } from '@/lib/utils'

export interface AssetListItem {
  id: string
  name: string
  subtitle?: string
  thumbnailUrl?: string | null
  /** Apply crisp pixel-art scaling for low-res pixel thumbnails */
  pixelatedThumbnail?: boolean
  /** Extra searchable tags */
  tags?: readonly string[]
  /** Resolved pipeline steps rendered as compact progress dots */
  steps?: readonly ResolvedStep[]
  /** Active background job count for this asset */
  runningJobsCount?: number
  /** Short running job label (e.g. '生成锚点') */
  runningJobLabel?: string
  /** Optional ISO timestamp shown as relative time */
  updatedAt?: string
  /** Optional status pill (e.g. '演示', '锁定', '5向') */
  badge?: string
  badgeVariant?: BadgeProps['variant']
  /** Whether delete action is allowed for this item (default: true when `onDelete` is provided) */
  deletable?: boolean
  /** Tooltip explaining why delete is disabled */
  deleteDisabledReason?: string
}

export interface AssetListProps {
  /** Header title, e.g. '角色列表' / '场景列表' */
  title?: string
  items: readonly AssetListItem[]
  selectedId: string | null
  onSelect: (id: string) => void
  onCreate?: () => void
  createLabel?: string
  createDisabled?: boolean
  createDisabledReason?: string
  onDelete?: (id: string) => void | Promise<void>
  /** Custom description for the delete confirmation dialog */
  deleteConfirmDescription?: (item: AssetListItem) => string
  /** Optional controlled search query */
  searchQuery?: string
  onSearchQueryChange?: (query: string) => void
  searchPlaceholder?: string
  loading?: boolean
  emptyText?: string
  emptySearchText?: string
  /** Extra controls below the search bar (e.g. category filter pills) */
  headerExtra?: ReactNode
  /** Optional pinned footer area */
  footer?: ReactNode
  /** Controlled collapsed state (optional) */
  collapsed?: boolean
  onToggleCollapse?: () => void
  className?: string
}

function summarizeStepsTooltip(steps: readonly ResolvedStep[]): string {
  return steps
    .map((s) => {
      if (s.state === 'done') return `${s.label} ✓`
      if (s.state === 'ready') return `${s.label} · 待完成`
      return `${s.label} · 未解锁`
    })
    .join(' / ')
}

export function AssetList({
  title = '资产列表',
  items,
  selectedId,
  onSelect,
  onCreate,
  createLabel = '新建',
  createDisabled = false,
  createDisabledReason,
  onDelete,
  deleteConfirmDescription,
  searchQuery,
  onSearchQueryChange,
  searchPlaceholder = '搜索名称或标签…',
  loading = false,
  emptyText = '暂无资产，点击上方按钮新建',
  emptySearchText = '没有匹配的资产',
  headerExtra,
  footer,
  collapsed = false,
  onToggleCollapse,
  className,
}: AssetListProps) {
  const [internalQuery, setInternalQuery] = useState('')
  const [pendingDeleteItem, setPendingDeleteItem] = useState<AssetListItem | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const query = searchQuery ?? internalQuery
  const setQuery = (next: string) => {
    if (onSearchQueryChange) {
      onSearchQueryChange(next)
    } else {
      setInternalQuery(next)
    }
  }

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((item) => {
      if (item.name.toLowerCase().includes(q)) return true
      if (item.id.toLowerCase().includes(q)) return true
      if (item.subtitle && item.subtitle.toLowerCase().includes(q)) return true
      if (item.badge && item.badge.toLowerCase().includes(q)) return true
      if (item.tags && item.tags.some((t) => t.toLowerCase().includes(q))) return true
      return false
    })
  }, [items, query])

  const handleConfirmDelete = async () => {
    if (!pendingDeleteItem || !onDelete || deleting) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await onDelete(pendingDeleteItem.id)
      setPendingDeleteItem(null)
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(false)
    }
  }

  if (collapsed) {
    return (
      <aside
        aria-label={title}
        className={cn(
          'flex h-full w-10 shrink-0 flex-col items-center gap-2 border-r border-slate-800/90 bg-[#0C1019] py-2.5',
          className
        )}
      >
        {onToggleCollapse && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onToggleCollapse}
                aria-label={`展开${title}`}
                className="text-slate-400 hover:text-white"
              >
                <PanelLeftOpen className="size-4" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">展开{title}</TooltipContent>
          </Tooltip>
        )}

        {onCreate && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  disabled={createDisabled}
                  onClick={onCreate}
                  aria-label={createLabel}
                  className="border-cyan-500/35 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="right">
              {createDisabled && createDisabledReason ? createDisabledReason : createLabel}
            </TooltipContent>
          </Tooltip>
        )}

        <span
          title={`共 ${items.length} 项`}
          className="mt-1 rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums"
        >
          {items.length}
        </span>
      </aside>
    )
  }

  const createButton = onCreate ? (
    <Button
      type="button"
      size="xs"
      disabled={createDisabled}
      onClick={onCreate}
      className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
    >
      <Plus className="size-3.5" aria-hidden="true" />
      <span>{createLabel}</span>
    </Button>
  ) : null

  return (
    <aside
      aria-label={title}
      className={cn(
        'flex h-full min-h-0 flex-col bg-[#0C1019] text-slate-100',
        className
      )}
    >
      {/* Header: Title + Count + Create + Collapse */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <h2 className="truncate text-xs font-semibold text-slate-100">{title}</h2>
          <span className="shrink-0 rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-400 tabular-nums">
            {items.length}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {createButton &&
            (createDisabled && createDisabledReason ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="inline-flex cursor-not-allowed">
                    <span className="pointer-events-none inline-flex">{createButton}</span>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">{createDisabledReason}</TooltipContent>
              </Tooltip>
            ) : (
              createButton
            ))}

          {onToggleCollapse && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={onToggleCollapse}
                  aria-label={`收起${title}`}
                  className="text-slate-400 hover:text-white"
                >
                  <PanelLeftClose className="size-3.5" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">收起{title}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Search & optional filter row */}
      <div className="shrink-0 space-y-2 border-b border-slate-800/70 px-2.5 py-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={`搜索${title}`}
            className="h-7.5 border-slate-800 bg-[#090C13] pr-7 pl-8 text-xs placeholder:text-slate-500"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="absolute top-1/2 right-1.5 -translate-y-1/2 cursor-pointer rounded p-0.5 text-slate-500 hover:text-slate-200"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>
        {headerExtra}
      </div>

      {/* Scrollable Asset Rows */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-1 p-2">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500">
              <Loader2 className="size-3.5 animate-spin text-cyan-400" aria-hidden="true" />
              <span>加载中…</span>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="px-2 py-8 text-center text-xs leading-relaxed text-slate-500">
              {query.trim() ? emptySearchText : emptyText}
            </div>
          ) : (
            filteredItems.map((item) => {
              const selected = item.id === selectedId
              const runningCount = item.runningJobsCount ?? 0
              const canDelete = Boolean(onDelete) && item.deletable !== false

              return (
                <div
                  key={item.id}
                  className={cn(
                    'group relative flex items-start gap-2 rounded-lg border p-2 transition-colors',
                    selected
                      ? 'border-cyan-400/50 bg-cyan-500/12 ring-1 ring-cyan-400/15'
                      : 'border-transparent bg-[#111622]/75 hover:border-slate-700/80 hover:bg-[#131A29]'
                  )}
                >
                  <button
                    type="button"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelect(item.id)}
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
                  >
                    {/* Thumbnail */}
                    <div className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-700/80 pixel-checker-sm">
                      {item.thumbnailUrl ? (
                        <img
                          src={item.thumbnailUrl}
                          alt={item.name}
                          loading="lazy"
                          className={cn(
                            'size-full object-contain',
                            item.pixelatedThumbnail && 'pixel-crisp'
                          )}
                        />
                      ) : (
                        <ImageIcon className="size-4 text-slate-600" aria-hidden="true" />
                      )}

                      {runningCount > 0 && (
                        <span
                          title={item.runningJobLabel || `有 ${runningCount} 个任务运行中`}
                          className="absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full border border-[#0C1019] bg-cyan-500 text-slate-950"
                        >
                          <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
                        </span>
                      )}
                    </div>

                    {/* Text + Step Progress Dots */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            'truncate text-xs leading-tight font-semibold',
                            selected ? 'text-white' : 'text-slate-200'
                          )}
                        >
                          {item.name}
                        </span>
                        {item.badge && (
                          <Badge
                            variant={item.badgeVariant ?? 'secondary'}
                            className="h-4 shrink-0 px-1 py-0 text-[9px] leading-none"
                          >
                            {item.badge}
                          </Badge>
                        )}
                      </div>

                      {item.subtitle && (
                        <div className="mt-0.5 truncate text-[10px] text-slate-400">
                          {item.subtitle}
                        </div>
                      )}

                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        {item.steps && item.steps.length > 0 ? (
                          <div
                            className="flex items-center gap-1"
                            title={summarizeStepsTooltip(item.steps)}
                            aria-label={summarizeStepsTooltip(item.steps)}
                          >
                            {item.steps.map((step) => (
                              <span
                                key={step.id}
                                className={cn(
                                  'size-1.5 rounded-full',
                                  step.state === 'done' && 'bg-emerald-400',
                                  step.state === 'ready' && 'bg-cyan-400/75',
                                  step.state === 'locked' && 'bg-slate-700'
                                )}
                              />
                            ))}
                          </div>
                        ) : (
                          <span />
                        )}

                        {runningCount > 0 ? (
                          <span className="inline-flex max-w-[92px] items-center gap-1 truncate rounded bg-cyan-500/15 px-1 py-0.5 font-mono text-[9px] leading-none text-cyan-200 tabular-nums">
                            {item.runningJobLabel || `运行中 ${runningCount}`}
                          </span>
                        ) : item.updatedAt ? (
                          <span className="shrink-0 font-mono text-[10px] leading-none text-slate-500 tabular-nums">
                            {formatRelativeTime(item.updatedAt)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>

                  {/* Delete Action */}
                  {onDelete &&
                    (canDelete ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setDeleteError(null)
                          setPendingDeleteItem(item)
                        }}
                        aria-label={`删除 ${item.name}`}
                        title={`删除「${item.name}」`}
                        className="shrink-0 cursor-pointer rounded p-1 text-slate-500 opacity-0 transition-opacity hover:bg-rose-500/15 hover:text-rose-300 focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </button>
                    ) : item.deleteDisabledReason ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            tabIndex={0}
                            className="shrink-0 cursor-not-allowed rounded p-1 text-slate-700 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="right">{item.deleteDisabledReason}</TooltipContent>
                      </Tooltip>
                    ) : null)}
                </div>
              )
            })
          )}
        </div>
      </ScrollArea>

      {footer && (
        <div className="shrink-0 border-t border-slate-800/80 bg-[#0A0E17] p-2.5">{footer}</div>
      )}

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={pendingDeleteItem !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setPendingDeleteItem(null)
            setDeleteError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除「{pendingDeleteItem?.name}」？</DialogTitle>
            <DialogDescription>
              {pendingDeleteItem && deleteConfirmDescription
                ? deleteConfirmDescription(pendingDeleteItem)
                : '删除后该资产及其所有版本文件将从本地项目目录中永久移除，此操作无法撤销。'}
            </DialogDescription>
          </DialogHeader>

          {deleteError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {deleteError}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={deleting}
              onClick={() => {
                setPendingDeleteItem(null)
                setDeleteError(null)
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
              <span>确认删除</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  )
}
