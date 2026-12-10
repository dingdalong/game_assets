import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  Clock,
  History,
  Info,
  Loader2,
  Palette,
  Settings,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { formatUsdApprox } from '@shared/types'
import {
  filterNotifications,
  formatDurationSec,
  formatNotificationTime,
  type ActivityNotification,
  type NotificationFilter,
  type NotificationLevel,
  type NotificationShortcut,
  type ToastItem,
} from '@/lib/notifications'

const AUTO_DISMISS_MS = 6000

const SHORTCUT_META: Record<
  NotificationShortcut,
  { label: string; icon: typeof History }
> = {
  open_history: { label: '查看留档', icon: History },
  open_settings: { label: '打开设置', icon: Settings },
  open_bible: { label: '一致性描述', icon: Palette },
}

function getLevelStyles(level: NotificationLevel): {
  icon: typeof CheckCircle2
  border: string
  bg: string
  iconClass: string
  badgeBg: string
  badgeText: string
  label: string
} {
  switch (level) {
    case 'success':
      return {
        icon: CheckCircle2,
        border: 'border-emerald-500/40',
        bg: 'bg-[#0E1A18]/96',
        iconClass: 'text-emerald-400',
        badgeBg: 'bg-emerald-500/15',
        badgeText: 'text-emerald-200',
        label: '成功',
      }
    case 'error':
      return {
        icon: XCircle,
        border: 'border-rose-500/50',
        bg: 'bg-[#1D1016]/97',
        iconClass: 'text-rose-400',
        badgeBg: 'bg-rose-500/18',
        badgeText: 'text-rose-200',
        label: '失败',
      }
    case 'warning':
      return {
        icon: AlertTriangle,
        border: 'border-amber-500/45',
        bg: 'bg-[#1C160E]/96',
        iconClass: 'text-amber-400',
        badgeBg: 'bg-amber-500/15',
        badgeText: 'text-amber-200',
        label: '注意',
      }
    default:
      return {
        icon: Info,
        border: 'border-cyan-500/40',
        bg: 'bg-[#0F1722]/96',
        iconClass: 'text-cyan-400',
        badgeBg: 'bg-cyan-500/15',
        badgeText: 'text-cyan-200',
        label: '提示',
      }
  }
}

interface ToastCardProps {
  toast: ToastItem
  onDismiss: (id: string, restoreFocus: boolean) => void
  onTriggerShortcut: (shortcut: NotificationShortcut) => void
  onOpenCenter: () => void
  registerCloseRef: (id: string, el: HTMLButtonElement | null) => void
}

function ToastCard({
  toast,
  onDismiss,
  onTriggerShortcut,
  onOpenCenter,
  registerCloseRef,
}: ToastCardProps) {
  const [paused, setPaused] = useState(false)
  const style = getLevelStyles(toast.level)
  const Icon = style.icon
  const durLabel = formatDurationSec(toast.durationMs)
  const shortcutMeta = toast.shortcut ? SHORTCUT_META[toast.shortcut] : null
  const ShortcutIcon = shortcutMeta?.icon

  useEffect(() => {
    if (toast.persistent || paused) return
    const timer = window.setTimeout(() => {
      onDismiss(toast.id, false)
    }, AUTO_DISMISS_MS)
    return () => window.clearTimeout(timer)
  }, [toast.id, toast.persistent, paused, onDismiss])

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setPaused(false)
        }
      }}
      className={`pf-toast-card pointer-events-auto w-[min(23.5rem,calc(100vw-2rem))] rounded-xl border ${style.border} ${style.bg} p-3.5 shadow-2xl shadow-black/60 backdrop-blur-md`}
    >
      <div className="flex items-start gap-2.5">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconClass}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold leading-snug text-white [overflow-wrap:anywhere]">
              {toast.title}
            </p>
            <button
              ref={(el) => registerCloseRef(toast.id, el)}
              type="button"
              onClick={() => onDismiss(toast.id, true)}
              aria-label={`关闭提示：${toast.title}`}
              className="-mt-0.5 -mr-1 shrink-0 cursor-pointer rounded-md p-1 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {toast.detail && (
            <p className="mt-1 text-[11px] leading-relaxed text-slate-300 [overflow-wrap:anywhere]">
              {toast.detail}
            </p>
          )}

          {(durLabel ||
            (typeof toast.costUsd === 'number' && toast.costUsd > 0) ||
            shortcutMeta ||
            toast.level === 'error') && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {durLabel && (
                <span className="inline-flex items-center gap-1 rounded bg-white/6 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                  <Clock className="h-2.5 w-2.5 text-slate-400" aria-hidden="true" />
                  {durLabel}
                </span>
              )}
              {typeof toast.costUsd === 'number' && toast.costUsd > 0 && (
                <span className="rounded bg-white/6 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200 tabular-nums">
                  {formatUsdApprox(toast.costUsd)}
                </span>
              )}
              {shortcutMeta && toast.shortcut && ShortcutIcon && (
                <button
                  type="button"
                  onClick={() => {
                    onDismiss(toast.id, false)
                    onTriggerShortcut(toast.shortcut!)
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-[11px] font-medium text-cyan-100 transition-colors hover:bg-cyan-500/25"
                >
                  <ShortcutIcon className="h-3 w-3" aria-hidden="true" />
                  {shortcutMeta.label}
                </button>
              )}
              {toast.level === 'error' && (
                <button
                  type="button"
                  onClick={() => {
                    onDismiss(toast.id, false)
                    onOpenCenter()
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-100 transition-colors hover:bg-rose-500/25"
                >
                  <Bell className="h-3 w-3" aria-hidden="true" />
                  打开通知中心
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

interface ToastStackProps {
  toasts: ToastItem[]
  suppressed?: boolean
  onDismiss: (id: string) => void
  onTriggerShortcut: (shortcut: NotificationShortcut) => void
  onOpenCenter: () => void
  fallbackFocusRef?: React.RefObject<HTMLButtonElement | null>
}

export function ToastStack({
  toasts,
  suppressed = false,
  onDismiss,
  onTriggerShortcut,
  onOpenCenter,
  fallbackFocusRef,
}: ToastStackProps) {
  const stackRef = useRef<HTMLDivElement>(null)
  const closeRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map())
  const announcedIdsRef = useRef<Set<string>>(new Set())
  const [politeAnnouncement, setPoliteAnnouncement] = useState('')
  const [assertiveAnnouncement, setAssertiveAnnouncement] = useState('')

  const visibleToasts = suppressed ? [] : toasts
  const supportsPopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover')

  // Sync top-layer manual popover state cleanly without light-dismissing on outside interaction
  useEffect(() => {
    const el = stackRef.current as (HTMLDivElement & {
      showPopover?: () => void
      hidePopover?: () => void
    }) | null
    if (!el || !supportsPopover) return
    try {
      if (visibleToasts.length > 0) {
        if (!el.matches(':popover-open')) el.showPopover?.()
      } else if (el.matches(':popover-open')) {
        el.hidePopover?.()
      }
    } catch {
      // Ignore transient popover state transitions during unmount
    }
  }, [visibleToasts.length, supportsPopover])

  // Announce new toasts via ariaNotify() with pre-mounted ARIA live region fallback
  useEffect(() => {
    const docWithNotify = document as Document & {
      ariaNotify?: (text: string, options?: { priority?: 'normal' | 'high' }) => void
    }
    for (const t of toasts) {
      if (announcedIdsRef.current.has(t.id)) continue
      announcedIdsRef.current.add(t.id)
      const hasAction = Boolean(t.shortcut || t.level === 'error')
      const text = `${t.title}${t.detail ? `：${t.detail}` : ''}${hasAction ? '，含快捷操作' : ''}`
      if (typeof docWithNotify.ariaNotify === 'function') {
        docWithNotify.ariaNotify(text, {
          priority: t.level === 'error' ? 'high' : 'normal',
        })
      } else if (t.level === 'error') {
        setAssertiveAnnouncement(text)
      } else {
        setPoliteAnnouncement(text)
      }
    }
  }, [toasts])

  const handleDismiss = (id: string, restoreFocus: boolean) => {
    if (restoreFocus) {
      const idx = visibleToasts.findIndex((t) => t.id === id)
      const remaining = visibleToasts.filter((t) => t.id !== id)
      const nextTarget = remaining[idx] || remaining[idx - 1]
      onDismiss(id)
      window.requestAnimationFrame(() => {
        if (nextTarget) {
          closeRefs.current.get(nextTarget.id)?.focus()
        } else {
          fallbackFocusRef?.current?.focus()
        }
      })
      return
    }
    onDismiss(id)
  }

  return (
    <>
      {/* Pre-mounted screen-reader live regions (fallback when document.ariaNotify is unsupported) */}
      <p className="sr-only">操作通知播报</p>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {politeAnnouncement}
      </div>
      <div aria-live="assertive" aria-atomic="true" className="sr-only">
        {assertiveAnnouncement}
      </div>

      <div
        ref={stackRef}
        role="region"
        aria-label="操作提示通知"
        {...(supportsPopover ? ({ popover: 'manual' } as Record<string, string>) : {})}
        className={`pf-toast-stack pointer-events-none flex flex-col items-end gap-2.5 ${
          supportsPopover ? '' : 'z-50'
        }`}
      >
        {visibleToasts.map((toast) => (
          <ToastCard
            key={toast.id}
            toast={toast}
            onDismiss={handleDismiss}
            onTriggerShortcut={onTriggerShortcut}
            onOpenCenter={onOpenCenter}
            registerCloseRef={(id, el) => {
              if (el) closeRefs.current.set(id, el)
              else closeRefs.current.delete(id)
            }}
          />
        ))}
      </div>
    </>
  )
}

interface NotificationCenterDrawerProps {
  open: boolean
  onClose: () => void
  notifications: ActivityNotification[]
  activeTaskLabel?: string | null
  activeTaskStartedAt?: number | null
  onMarkAllRead: () => void
  onClearAll: () => void
  onTriggerShortcut: (shortcut: NotificationShortcut) => void
}

export function NotificationCenterDrawer({
  open,
  onClose,
  notifications,
  activeTaskLabel,
  activeTaskStartedAt,
  onMarkAllRead,
  onClearAll,
  onTriggerShortcut,
}: NotificationCenterDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [filter, setFilter] = useState<NotificationFilter>('all')
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!open || !activeTaskLabel) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [open, activeTaskLabel])

  // Open/close native modal <dialog> cleanly via showModal()
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  // Sync native close (Esc, closedby="any", or close button) & reset returnValue
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const handleClose = () => {
      dialog.returnValue = ''
      onClose()
    }
    dialog.addEventListener('close', handleClose)
    return () => dialog.removeEventListener('close', handleClose)
  }, [onClose])

  // Light-dismiss fallback for browsers without native dialog.closedBy (e.g. Safari)
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return
    let pressedOutside = false
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect()
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e)
    }
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close()
      }
      pressedOutside = false
    }
    dialog.addEventListener('pointerdown', onDown)
    dialog.addEventListener('pointerup', onUp)
    return () => {
      dialog.removeEventListener('pointerdown', onDown)
      dialog.removeEventListener('pointerup', onUp)
    }
  }, [])

  const counts = useMemo(() => {
    let success = 0
    let error = 0
    let info = 0
    let unread = 0
    for (const n of notifications) {
      if (!n.read) unread++
      if (n.level === 'success') success++
      else if (n.level === 'error' || n.level === 'warning') error++
      else info++
    }
    return { all: notifications.length, success, error, info, unread }
  }, [notifications])

  const filtered = useMemo(
    () => filterNotifications(notifications, filter),
    [notifications, filter]
  )

  const elapsedActiveSec =
    activeTaskLabel && activeTaskStartedAt
      ? Math.max(0, Math.floor((nowMs - activeTaskStartedAt) / 1000))
      : null

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="notification-center-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      className="pf-drawer-dialog"
    >
      <div className="flex h-full flex-col border-l border-slate-800 bg-[#111622] text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10">
              <Bell className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id="notification-center-title" className="truncate text-sm font-semibold text-white">
                通知中心
              </h1>
              <p className="text-[10px] text-slate-400 tabular-nums">
                最近操作记录与报错明细（本地保留最新 50 条）
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {counts.unread > 0 && (
              <button
                type="button"
                onClick={onMarkAllRead}
                title="全部标记为已读"
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
              >
                <CheckCheck className="h-3 w-3" aria-hidden="true" />
                <span>已读</span>
              </button>
            )}
            {notifications.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                title="清空通知记录"
                aria-label="清空通知记录"
                className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-[#0D111A] p-1.5 text-slate-400 transition-colors hover:border-rose-500/40 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              autoFocus
              onClick={() => dialogRef.current?.close()}
              aria-label="关闭通知中心"
              className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-[#0D111A] p-1.5 text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Active Running Task Banner */}
        {activeTaskLabel && (
          <div className="border-b border-cyan-500/25 bg-cyan-950/30 px-4 py-2.5">
            <div className="flex items-start gap-2.5">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-cyan-100">正在执行中</span>
                  {elapsedActiveSec !== null && (
                    <span className="font-mono text-[11px] text-cyan-300 tabular-nums">
                      已耗时 {elapsedActiveSec}s
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed text-cyan-200/85 [overflow-wrap:anywhere]">
                  {activeTaskLabel}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 px-4 py-2.5">
          {(
            [
              { id: 'all', label: '全部', count: counts.all },
              { id: 'success', label: '成功', count: counts.success },
              { id: 'error', label: '报错/警告', count: counts.error },
              { id: 'info', label: '提示', count: counts.info },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(tab.id)}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? tab.id === 'error'
                      ? 'border-rose-400/50 bg-rose-500/18 text-rose-100'
                      : 'border-cyan-400/50 bg-cyan-500/18 text-cyan-100'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-[10px] opacity-80 tabular-nums">{tab.count}</span>
              </button>
            )
          })}
        </div>

        {/* Notification List */}
        <div className="studio-scroll flex-1 space-y-2.5 overflow-y-auto p-4">
          {filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-[#0D111A]/60 p-6 text-center">
              <Bell className="mx-auto mb-2 h-5 w-5 text-slate-500" aria-hidden="true" />
              <p className="text-xs font-medium text-slate-300">
                {notifications.length === 0 ? '暂无操作记录' : '当前筛选分类下暂无记录'}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                生成定妆、微调、重刷 8 向锚点、生成动画、恢复留档或同步导出后，耗时、费用和报错详情都会记录在这里。
              </p>
            </div>
          ) : (
            filtered.map((item) => {
              const style = getLevelStyles(item.level)
              const Icon = style.icon
              const durLabel = formatDurationSec(item.durationMs)
              const shortcutMeta = item.shortcut ? SHORTCUT_META[item.shortcut] : null
              const ShortcutIcon = shortcutMeta?.icon

              return (
                <article
                  key={item.id}
                  className={`rounded-xl border p-3 transition-colors ${
                    item.level === 'error'
                      ? 'border-rose-500/35 bg-rose-950/20'
                      : item.level === 'warning'
                        ? 'border-amber-500/30 bg-amber-950/15'
                        : 'border-slate-800 bg-[#0D111A]'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconClass}`} aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {!item.read && (
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                item.level === 'error' ? 'bg-rose-400' : 'bg-cyan-400'
                              }`}
                              aria-label="未读"
                            />
                          )}
                          <h2 className="text-xs font-semibold text-white [overflow-wrap:anywhere]">
                            {item.title}
                          </h2>
                        </div>
                        <time
                          dateTime={item.createdAt}
                          className="shrink-0 font-mono text-[10px] text-slate-500 tabular-nums"
                        >
                          {formatNotificationTime(item.createdAt)}
                        </time>
                      </div>

                      {item.detail && (
                        <p className="mt-1.5 select-text text-[11px] leading-relaxed text-slate-300 [overflow-wrap:anywhere]">
                          {item.detail}
                        </p>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${style.badgeBg} ${style.badgeText}`}
                        >
                          {style.label}
                        </span>
                        {durLabel && (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                            <Clock className="h-2.5 w-2.5 text-slate-400" aria-hidden="true" />
                            {durLabel}
                          </span>
                        )}
                        {typeof item.costUsd === 'number' && item.costUsd > 0 && (
                          <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300 tabular-nums">
                            {formatUsdApprox(item.costUsd)}
                          </span>
                        )}
                        {shortcutMeta && item.shortcut && ShortcutIcon && (
                          <button
                            type="button"
                            onClick={() => {
                              dialogRef.current?.close()
                              onTriggerShortcut(item.shortcut!)
                            }}
                            className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md border border-cyan-500/35 bg-cyan-500/12 px-2 py-0.5 text-[11px] font-medium text-cyan-200 transition-colors hover:bg-cyan-500/22"
                          >
                            <ShortcutIcon className="h-3 w-3" aria-hidden="true" />
                            {shortcutMeta.label}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              )
            })
          )}
        </div>
      </div>
    </dialog>
  )
}
