const DEFAULT_LOCALE = 'zh-CN'
const USD_LOCALE = 'en-US'

export interface FormatUsdOptions {
  minimumFractionDigits?: number
  maximumFractionDigits?: number
  compact?: boolean
}

export interface FormatDateTimeOptions {
  locale?: string
  includeSeconds?: boolean
  dateOnly?: boolean
  timeOnly?: boolean
}

export interface FormatRelativeTimeOptions {
  now?: Date | number
  locale?: string
  style?: Intl.RelativeTimeFormatStyle
}

export interface FormatDurationOptions {
  locale?: string
  style?: 'narrow' | 'short' | 'long' | 'digital'
}

interface DurationInput {
  hours?: number
  minutes?: number
  seconds?: number
  milliseconds?: number
}

interface IntlDurationFormatInstance {
  format(duration: DurationInput): string
}

interface IntlDurationFormatConstructor {
  new (
    locale?: string,
    options?: {
      style?: 'narrow' | 'short' | 'long' | 'digital'
      millisecondsDisplay?: 'auto' | 'always'
    }
  ): IntlDurationFormatInstance
}

const numberFormatCache = new Map<string, Intl.NumberFormat>()
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>()
const relativeTimeFormatCache = new Map<string, Intl.RelativeTimeFormat>()
const durationFormatCache = new Map<string, IntlDurationFormatInstance>()

function getNumberFormatter(
  locale: string,
  options: Intl.NumberFormatOptions
): Intl.NumberFormat {
  const key = `${locale}:${JSON.stringify(options)}`
  let formatter = numberFormatCache.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options)
    numberFormatCache.set(key, formatter)
  }
  return formatter
}

function getDateTimeFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  const key = `${locale}:${JSON.stringify(options)}`
  let formatter = dateTimeFormatCache.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    dateTimeFormatCache.set(key, formatter)
  }
  return formatter
}

function getRelativeTimeFormatter(
  locale: string,
  style: Intl.RelativeTimeFormatStyle
): Intl.RelativeTimeFormat {
  const key = `${locale}:${style}`
  let formatter = relativeTimeFormatCache.get(key)
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style })
    relativeTimeFormatCache.set(key, formatter)
  }
  return formatter
}

function getDurationFormatter(
  locale: string,
  style: 'narrow' | 'short' | 'long' | 'digital'
): IntlDurationFormatInstance | null {
  const ctor = (Intl as { DurationFormat?: IntlDurationFormatConstructor }).DurationFormat
  if (typeof ctor !== 'function') return null
  const key = `${locale}:${style}`
  let formatter = durationFormatCache.get(key)
  if (!formatter) {
    formatter = new ctor(locale, { style })
    durationFormatCache.set(key, formatter)
  }
  return formatter
}

function toValidDate(input: Date | string | number | null | undefined): Date | null {
  if (input === null || input === undefined) return null
  const date = input instanceof Date ? input : new Date(input)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatUsd(
  amount: number | null | undefined,
  options: FormatUsdOptions = {}
): string {
  const safeAmount =
    typeof amount === 'number' && Number.isFinite(amount) ? amount : 0
  const abs = Math.abs(safeAmount)
  const isSubCent = abs > 0 && abs < 0.01

  const minimumFractionDigits =
    options.minimumFractionDigits ?? (isSubCent ? 3 : 2)
  const maximumFractionDigits =
    options.maximumFractionDigits ??
    Math.max(minimumFractionDigits, isSubCent ? 4 : 2)

  const formatter = getNumberFormatter(USD_LOCALE, {
    style: 'currency',
    currency: 'USD',
    notation: options.compact ? 'compact' : 'standard',
    minimumFractionDigits,
    maximumFractionDigits,
  })
  return formatter.format(safeAmount)
}

export function formatDateTime(
  input: Date | string | number | null | undefined,
  options: FormatDateTimeOptions = {}
): string {
  const date = toValidDate(input)
  if (!date) return typeof input === 'string' && input.trim() ? input : '—'

  const locale = options.locale ?? DEFAULT_LOCALE
  if (options.dateOnly) {
    return getDateTimeFormatter(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  }

  if (options.timeOnly) {
    return getDateTimeFormatter(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: options.includeSeconds === false ? undefined : '2-digit',
      hour12: false,
    }).format(date)
  }

  return getDateTimeFormatter(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: options.includeSeconds ? '2-digit' : undefined,
    hour12: false,
  }).format(date)
}

export function formatTime(
  input: Date | string | number | null | undefined,
  options: { locale?: string; includeSeconds?: boolean } = {}
): string {
  return formatDateTime(input, {
    locale: options.locale,
    includeSeconds: options.includeSeconds ?? true,
    timeOnly: true,
  })
}

export function formatRelativeTime(
  input: Date | string | number | null | undefined,
  options: FormatRelativeTimeOptions = {}
): string {
  const date = toValidDate(input)
  if (!date) return '—'

  const nowMs =
    options.now instanceof Date
      ? options.now.getTime()
      : typeof options.now === 'number' && Number.isFinite(options.now)
        ? options.now
        : Date.now()
  const diffSec = Math.round((date.getTime() - nowMs) / 1000)
  const absSec = Math.abs(diffSec)
  const formatter = getRelativeTimeFormatter(
    options.locale ?? DEFAULT_LOCALE,
    options.style ?? 'short'
  )

  if (absSec < 5) return formatter.format(0, 'second')
  if (absSec < 60) return formatter.format(diffSec, 'second')

  const diffMin = Math.round(diffSec / 60)
  if (Math.abs(diffMin) < 60) return formatter.format(diffMin, 'minute')

  const diffHour = Math.round(diffSec / 3600)
  if (Math.abs(diffHour) < 24) return formatter.format(diffHour, 'hour')

  const diffDay = Math.round(diffSec / 86400)
  if (Math.abs(diffDay) < 30) return formatter.format(diffDay, 'day')

  const diffMonth = Math.round(diffDay / 30)
  if (Math.abs(diffMonth) < 12) return formatter.format(diffMonth, 'month')

  const diffYear = Math.round(diffDay / 365)
  return formatter.format(diffYear, 'year')
}

export function formatDurationMs(
  ms: number | null | undefined,
  options: FormatDurationOptions = {}
): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—'

  const roundedMs = Math.round(ms)
  if (roundedMs === 0) return '0ms'

  const locale = options.locale ?? DEFAULT_LOCALE
  const style = options.style ?? 'narrow'
  const formatter = getDurationFormatter(locale, style)

  if (roundedMs < 1000) {
    const formatted = formatter?.format({ milliseconds: roundedMs })
    return formatted || `${roundedMs}ms`
  }

  const totalSeconds = Math.round(roundedMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (formatter) {
    const duration: DurationInput = {}
    if (hours > 0) duration.hours = hours
    if (minutes > 0) duration.minutes = minutes
    if (seconds > 0 || (hours === 0 && minutes === 0)) duration.seconds = seconds
    const formatted = formatter.format(duration)
    if (formatted) return formatted
  }

  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${(roundedMs / 1000).toFixed(1)}s`
}

export function formatErrorMessage(err: unknown, fallback = '操作失败'): string {
  if (err instanceof Error && err.message) return err.message
  if (typeof err === 'string' && err.trim()) return err
  const text = err == null ? '' : String(err)
  return text || fallback
}
