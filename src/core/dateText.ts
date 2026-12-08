import type { CalendarSelectionMode, CalendarSelectionValue } from './calendar-selection.js'

export const dateFieldFormats = ['locale', 'iso', 'dmy', 'mdy'] as const
export type DateFieldFormat = typeof dateFieldFormats[number]

export function resolveDateFormat(format: DateFieldFormat, locale = 'en-US'): Exclude<DateFieldFormat, 'locale'> {
  if (format !== 'locale') return format
  const first = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date(2000, 0, 1)).find(part => part.type === 'day' || part.type === 'month' || part.type === 'year')
  return first?.type === 'month' ? 'mdy' : first?.type === 'year' ? 'iso' : 'dmy'
}

const pad = (value: number) => String(value).padStart(2, '0')

export function formatDateText(date: Date, format: Exclude<DateFieldFormat, 'locale'>, time = false) {
  const [year, month, day] = [String(date.getFullYear()).padStart(4, '0'), pad(date.getMonth() + 1), pad(date.getDate())]
  const text = format === 'dmy' ? `${day}.${month}.${year}` : format === 'mdy' ? `${month}/${day}/${year}` : `${year}-${month}-${day}`
  if (!time) return text
  return `${text}${format === 'iso' ? 'T' : ' '}${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function dateTextPlaceholder(format: Exclude<DateFieldFormat, 'locale'>, time: boolean) {
  const date = format === 'dmy' ? 'DD.MM.YYYY' : format === 'mdy' ? 'MM/DD/YYYY' : 'YYYY-MM-DD'
  return time ? `${date}${format === 'iso' ? 'T' : ' '}HH:mm` : date
}

export function parseDateText(text: string, format: Exclude<DateFieldFormat, 'locale'>, time = false, previous?: Date | null): Date | undefined {
  const value = text.trim()
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?$/.exec(value)
  const local = /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:[T ](\d{1,2}):(\d{2}))?$/.exec(value)
  if (!iso && format === 'iso') return
  const parts = iso ?? local
  if (!parts || (!time && parts[4] !== undefined)) return
  const year = Number(parts[iso ? 1 : 3])
  const month = Number(parts[iso || format === 'dmy' ? 2 : 1])
  const day = Number(parts[iso ? 3 : format === 'dmy' ? 1 : 2])
  const hour = Number(parts[4] ?? (time ? previous?.getHours() : undefined) ?? 0)
  const minute = Number(parts[5] ?? (time ? previous?.getMinutes() : undefined) ?? 0)
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(hour, minute, 0, 0)
  if (date.getFullYear() === year && date.getMonth() + 1 === month && date.getDate() === day && date.getHours() === hour && date.getMinutes() === minute) return date
  return undefined
}

export function formatSelectionText(value: CalendarSelectionValue, format: Exclude<DateFieldFormat, 'locale'>) {
  if (value === null) return ''
  if (value instanceof Date) return formatDateText(value, format)
  const dates = 'start' in value ? [value.start, value.end] : value
  return dates.filter(date => date !== null).map(date => formatDateText(date, format)).join('start' in value ? ' – ' : ', ')
}

export function parseSelectionText(text: string, format: Exclude<DateFieldFormat, 'locale'>, mode: CalendarSelectionMode): CalendarSelectionValue | undefined {
  if (!text.trim()) return mode === 'range' ? { start: null, end: null } : mode === 'multiple' ? [] : null
  if (mode === 'single') return parseDateText(text, format)
  const dates = text.split(/\s*(?:,|[–—]|\.\.|\s-\s)\s*/).map(part => parseDateText(part, format))
  if (dates.some(date => date === undefined)) return
  const valid = dates as Date[]
  if (mode === 'multiple') return valid
  return valid.length <= 2 ? { start: valid[0] ?? null, end: valid[1] ?? null } : undefined
}
