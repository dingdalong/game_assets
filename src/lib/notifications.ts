export type NotificationLevel = 'info' | 'success' | 'warning' | 'error'

export type NotificationShortcut = 'open_history' | 'open_settings' | 'open_bible'

export type NotificationFilter = 'all' | 'success' | 'error' | 'info'

export interface ActivityNotification {
  id: string
  level: NotificationLevel
  title: string
  detail?: string
  createdAt: string
  durationMs?: number
  costUsd?: number
  read: boolean
  shortcut?: NotificationShortcut
}

export interface ToastItem {
  id: string
  notificationId: string
  level: NotificationLevel
  title: string
  detail?: string
  durationMs?: number
  costUsd?: number
  shortcut?: NotificationShortcut
  persistent: boolean
}

export interface NotifyInput {
  level: NotificationLevel
  title: string
  detail?: string
  durationMs?: number
  costUsd?: number
  shortcut?: NotificationShortcut
  /** Whether to also show a floating toast (defaults to true) */
  toast?: boolean
  /** Override persistence (defaults to true for error/warning, false for success/info) */
  persistent?: boolean
}

export const NOTIFICATION_STORAGE_KEY = 'pixelforge_activity_notifications_v1'
export const MAX_STORED_NOTIFICATIONS = 50
export const MAX_VISIBLE_TOASTS = 4

export function createNotificationRecord(input: NotifyInput): ActivityNotification {
  const id = `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  return {
    id,
    level: input.level,
    title: input.title,
    detail: input.detail,
    createdAt: new Date().toISOString(),
    durationMs: input.durationMs,
    costUsd: input.costUsd,
    read: false,
    shortcut: input.shortcut,
  }
}

export function createToastFromNotification(
  notification: ActivityNotification,
  persistentOverride?: boolean
): ToastItem {
  const persistent =
    persistentOverride !== undefined
      ? persistentOverride
      : notification.level === 'error' || notification.level === 'warning'
  return {
    id: `toast_${notification.id}`,
    notificationId: notification.id,
    level: notification.level,
    title: notification.title,
    detail: notification.detail,
    durationMs: notification.durationMs,
    costUsd: notification.costUsd,
    shortcut: notification.shortcut,
    persistent,
  }
}

export function appendNotification(
  list: ActivityNotification[],
  next: ActivityNotification,
  maxItems = MAX_STORED_NOTIFICATIONS
): ActivityNotification[] {
  return [next, ...list].slice(0, Math.max(1, maxItems))
}

export function markAllNotificationsRead(list: ActivityNotification[]): ActivityNotification[] {
  let changed = false
  const next = list.map((item) => {
    if (item.read) return item
    changed = true
    return { ...item, read: true }
  })
  return changed ? next : list
}

export function filterNotifications(
  list: ActivityNotification[],
  filter: NotificationFilter
): ActivityNotification[] {
  if (filter === 'all') return list
  if (filter === 'error') {
    return list.filter((item) => item.level === 'error' || item.level === 'warning')
  }
  return list.filter((item) => item.level === filter)
}

export function countUnreadNotifications(list: ActivityNotification[]): {
  total: number
  errors: number
} {
  let total = 0
  let errors = 0
  for (const item of list) {
    if (!item.read) {
      total++
      if (item.level === 'error' || item.level === 'warning') errors++
    }
  }
  return { total, errors }
}

export function formatDurationSec(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatNotificationTime(iso: string): string {
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    const now = new Date()
    const hh = String(d.getHours()).padStart(2, '0')
    const mi = String(d.getMinutes()).padStart(2, '0')
    const ss = String(d.getSeconds()).padStart(2, '0')
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    if (sameDay) return `${hh}:${mi}:${ss}`
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    return `${mm}-${dd} ${hh}:${mi}:${ss}`
  } catch {
    return iso
  }
}

export function loadStoredNotifications(): ActivityNotification[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(NOTIFICATION_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is ActivityNotification =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.title === 'string' &&
          typeof item.createdAt === 'string' &&
          ['info', 'success', 'warning', 'error'].includes(String(item.level))
      )
      .slice(0, MAX_STORED_NOTIFICATIONS)
  } catch {
    return []
  }
}

export function saveStoredNotifications(list: ActivityNotification[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      NOTIFICATION_STORAGE_KEY,
      JSON.stringify(list.slice(0, MAX_STORED_NOTIFICATIONS))
    )
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}
