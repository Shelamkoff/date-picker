export type MonthDisplay = 'long' | 'short' | 'narrow' | 'numeric' | '2-digit'

const FORMATTER_CACHE_LIMIT = 32
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>()
const monthLabelCache = new Map<string, readonly string[]>()
const numberFormatterCache = new Map<string, Intl.NumberFormat>()

function cached<K, V>(cache: Map<K, V>, key: K, create: () => V): V {
  const existing = cache.get(key)
  if (existing !== undefined) {
    cache.delete(key)
    cache.set(key, existing)
    return existing
  }

  const value = create()
  cache.set(key, value)
  if (cache.size > FORMATTER_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return value
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDatePickerValue(
  value: Date,
  enableTime: boolean,
  locale = 'en-US',
): string {
  const year = Date.prototype.getFullYear.call(value)
  const era = year <= 0
  // Only local civil fields are displayed (never the zone name or offset).
  // Carry these fields in UTC so a cached formatter cannot use a stale
  // default zone, without constructing a new Intl formatter on every call.
  const nominal = new Date(0)
  nominal.setUTCFullYear(year, Date.prototype.getMonth.call(value), Date.prototype.getDate.call(value))
  if (enableTime) nominal.setUTCHours(Date.prototype.getHours.call(value), Date.prototype.getMinutes.call(value))
  const options: Intl.DateTimeFormatOptions = {
    calendar: 'gregory',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(era ? { era: 'short' } : {}),
    ...(enableTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const } : {}),
  }
  if (!Number.isFinite(nominal.getTime())) {
    // At a Date limit, a valid local civil time may not fit the UTC carrier.
    // The original instant is still valid. Keep the platform's exact result.
    return new Intl.DateTimeFormat(locale, options).format(value)
  }
  const key = JSON.stringify([locale, enableTime, era])
  const formatter = cached(dateFormatterCache, key, () => new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }))
  return formatter.format(nominal)
}

export function createMonthFormatter(
  locale = 'en-US',
  display: MonthDisplay = 'short',
): (month: number) => string {
  const key = `${locale}|${display}`
  const labels = cached(monthLabelCache, key, () => {
    const formatter = new Intl.DateTimeFormat(locale, { calendar: 'gregory', month: display, timeZone: 'UTC' })
    return Array.from({ length: 12 }, (_, index) => {
      const date = new Date(Date.UTC(2000, index, 1, 12))
      const raw = formatter.format(date)
      if (display === 'numeric' || display === '2-digit') return raw
      const label = raw.replace(/\.$/, '')
      return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1)
    })
  })

  return month => labels[Math.trunc(month) - 1] ?? String(month)
}

export function createNumberFormatter(
  locale = 'en-US',
  minimumIntegerDigits = 1,
  useGrouping = false,
): (value: number) => string {
  const key = `${locale}|${minimumIntegerDigits}|${useGrouping ? 'group' : 'plain'}`
  const formatter = cached(numberFormatterCache, key, () => new Intl.NumberFormat(locale, {
    minimumIntegerDigits,
    useGrouping,
  }))
  return value => formatter.format(value)
}
