import { isValidDate } from './calendar.js'
import { DatePickerController } from './controller.js'

export interface TimePickerConstraints {
  readonly minTime?: string | null
  readonly maxTime?: string | null
  readonly minuteStep?: number
  readonly now?: (() => Date) | null
}

export function timeToDate(value: string): Date {
  if (typeof value !== 'string') throw new RangeError('Time must be in HH:mm format')
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  const hours = Number(match?.[1])
  const minutes = Number(match?.[2])
  if (!match || hours > 23 || minutes > 59) throw new RangeError('Time must be in HH:mm format')
  return new Date(2000, 0, 1, hours, minutes)
}

export function formatTimeValue(value: Date): string {
  if (!isValidDate(value)) throw new RangeError('Time requires a valid Date')
  return `${String(Date.prototype.getHours.call(value)).padStart(2, '0')}:${String(Date.prototype.getMinutes.call(value)).padStart(2, '0')}`
}

export function timePickerDateOptions(options: TimePickerConstraints) {
  const now = options.now
  if (now != null && typeof now !== 'function') throw new TypeError('now must be a function or null')
  return {
    enableTime: true,
    pastYears: 0,
    futureYears: 0,
    minDate: timeToDate(options.minTime ?? '00:00'),
    maxDate: timeToDate(options.maxTime ?? '23:59'),
    minuteStep: options.minuteStep ?? 1,
    now: () => timeToDate(formatTimeValue(now?.() ?? new Date())),
  }
}

export function normalizeTimeValue(value: string, options: TimePickerConstraints = {}): string {
  const controller = new DatePickerController(timePickerDateOptions(options), timeToDate(value))
  return formatTimeValue(controller.value!)
}
