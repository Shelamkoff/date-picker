import type { DateBounds } from './types.js'
import type { CalendarSelectionMode, CalendarSelectionValue } from './calendar-selection.js'
import { dateToParts, dayInterval, exactLocalDateTimes, isValidDate, cloneDate, rangeIntersects, startOfDay, yearInterval } from './calendar.js'

export const dateFieldFormats = ['locale', 'iso', 'dmy', 'mdy'] as const
export type DateFieldFormat = typeof dateFieldFormats[number]

export function resolveDateFormat(format: DateFieldFormat, locale = 'en-US'): Exclude<DateFieldFormat, 'locale'> {
  if (!dateFieldFormats.includes(format)) throw new RangeError('Unknown date text format')
  if (format !== 'locale') return format
  const first = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric', calendar: 'gregory' })
    .formatToParts(new Date(2000, 0, 1)).find(part => part.type === 'day' || part.type === 'month' || part.type === 'year')
  return first?.type === 'month' ? 'mdy' : first?.type === 'year' ? 'iso' : 'dmy'
}

const pad = (value: number) => String(value).padStart(2, '0')

// Read each instant before another option getter can mutate the same Date.
function snapshot(value: Date | null | undefined): Date | null {
  return isValidDate(value) ? cloneDate(value) : value ?? null
}

export function formatDateText(date: Date, format: Exclude<DateFieldFormat, 'locale'>, time = false) {
  const parts = dateToParts(date)
  if (parts.year < 0 || parts.year > 9999) throw new RangeError('Date text requires a valid four-digit Gregorian year')
  const year = String(parts.year).padStart(4, '0')
  const month = pad(parts.month)
  const day = pad(parts.day)
  const text = format === 'dmy' ? `${day}.${month}.${year}` : format === 'mdy' ? `${month}/${day}/${year}` : `${year}-${month}-${day}`
  if (!time) return text
  return `${text}${format === 'iso' ? 'T' : ' '}${pad(parts.hour)}:${pad(parts.minute)}`
}

export function dateTextPlaceholder(format: Exclude<DateFieldFormat, 'locale'>, time: boolean) {
  const date = format === 'dmy' ? 'DD.MM.YYYY' : format === 'mdy' ? 'MM/DD/YYYY' : 'YYYY-MM-DD'
  return time ? `${date}${format === 'iso' ? 'T' : ' '}HH:mm` : date
}

export function parseDateText(text: string, format: Exclude<DateFieldFormat, 'locale'>, time = false, previous?: Date | null, timeBounds?: DateBounds): Date | undefined {
  const value = text.trim()
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?$/.exec(value)
  const local = /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:[T ](\d{1,2}):(\d{2}))?$/.exec(value)
  if (!iso && format === 'iso') return
  const parts = iso ?? local
  if (!parts || (!time && parts[4] !== undefined)) return
  const year = Number(parts[iso ? 1 : 3])
  const month = Number(parts[iso || format === 'dmy' ? 2 : 1])
  const day = Number(parts[iso ? 3 : format === 'dmy' ? 1 : 2])
  if (!time) return dayInterval(year, month, day, false)?.[0]
  // Use the instant shown by formatDateText for both the clock and DST fold.
  previous = snapshot(previous)
  const hour = Number(parts[4] ?? previous?.getHours() ?? 0)
  const minute = Number(parts[5] ?? previous?.getMinutes() ?? 0)
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined
  // Resolve the allowed occurrences before preferring the previous offset.
  // Clamping an excluded occurrence would change an otherwise valid wall time.
  const bounds = timeBounds && { min: snapshot(timeBounds.min), max: snapshot(timeBounds.max) }
  const candidates = exactLocalDateTimes(year, month, day, hour, minute).filter(date =>
    !bounds || rangeIntersects(date, date, bounds))
  if (isValidDate(previous)) {
    if (previous.getFullYear() === year && previous.getMonth() + 1 === month && previous.getDate() === day) {
      const expected = previous.getTime() + ((hour - previous.getHours()) * 60 + minute - previous.getMinutes()) * 60_000
        - previous.getSeconds() * 1000 - previous.getMilliseconds()
      const occurrence = candidates.find(date => date.getTime() === expected)
      if (occurrence) return occurrence
    }
    const sameOffset = candidates.find(date => date.getTimezoneOffset() === previous.getTimezoneOffset())
    if (sameOffset) return sameOffset
  }
  return candidates[0]
}

export function formatSelectionText(value: CalendarSelectionValue, format: Exclude<DateFieldFormat, 'locale'>) {
  if (value === null) return ''
  if (value instanceof Date || isValidDate(value)) return formatDateText(value, format)
  const dates = 'start' in value ? [value.start, value.end] : value
  return dates.filter(date => date !== null).map(date => formatDateText(date, format)).join('start' in value ? ' – ' : ', ')
}

export function parseSelectionText(text: string, format: Exclude<DateFieldFormat, 'locale'>, mode: CalendarSelectionMode): CalendarSelectionValue | undefined {
  if (!text.trim()) return mode === 'range' ? { start: null, end: null } : mode === 'multiple' ? [] : null
  if (mode === 'single') return parseDateText(text, format)
  // parseDateText trims each part. Matching leading whitespace at every
  // potential separator would rescan long runs of pasted spaces.
  const dates = text.split(/,|[–—]|\.\.|\s-\s/).map(part => parseDateText(part, format))
  if (dates.some(date => date === undefined)) return
  const valid = dates as Date[]
  if (mode === 'multiple') return valid
  return valid.length <= 2 ? { start: valid[0] ?? null, end: valid[1] ?? null } : undefined
}

// Text dates deliberately use four-digit Gregorian years. Constrain the
// panel as well, so every selectable value can be represented in the input.
export function resolveDateTextBounds<T extends { readonly minDate?: Date | null; readonly maxDate?: Date | null }>(options: T, enableTime = false): T & { minDate: Date; maxDate: Date } {
  const lower = yearInterval(0, enableTime)?.[0]
  const upper = yearInterval(9999, enableTime)?.[1]
  if (!lower || !upper) throw new RangeError('Text date domain is not representable')
  const minimum = snapshot(options.minDate)
  if (minimum != null && !isValidDate(minimum)) throw new RangeError('Invalid minDate')
  const maximum = snapshot(options.maxDate)
  if (maximum != null && !isValidDate(maximum)) throw new RangeError('Invalid maxDate')
  const minDate = minimum && minimum > lower ? minimum : lower
  const maxDate = maximum && maximum < upper ? maximum : upper
  function bounded(minDate: Date, maxDate: Date) {
    // Match object spread, including symbol keys, without reading either
    // date twice or letting another getter mutate a not-yet-cloned limit.
    const keys = Reflect.ownKeys(options).filter(key => key !== 'minDate' && key !== 'maxDate'
      && Object.prototype.propertyIsEnumerable.call(options, key))
    const other = Object.fromEntries(keys.map(key => [key, Reflect.get(options, key)]))
    return { ...other, minDate, maxDate } as T & { minDate: Date; maxDate: Date }
  }
  if (minDate > maxDate) {
    // The date-only upper bound is the first valid instant of its day.
    // Later times on that same day still leave one selectable date.
    if (!enableTime && startOfDay(minDate).getTime() === startOfDay(maxDate).getTime()) {
      const day = startOfDay(minDate)
      return bounded(day, cloneDate(day))
    }
    throw new RangeError('Date bounds are outside the text date domain')
  }
  return bounded(minDate, maxDate)
}
