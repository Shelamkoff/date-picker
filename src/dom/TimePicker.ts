import type { DatePickerChangeReason } from '../core/types.js'
import { formatTimeValue, timePickerDateOptions, timeToDate, type TimePickerConstraints } from '../core/time.js'
import { DatePicker, updateWheelOptions, WIDGET_OPTION_KEYS, type DatePickerWidgetOptions } from './DatePicker.js'
import { wheelChangeDetail, type InternalWheelEvents } from './change-event.js'

export interface TimePickerOptions extends Omit<DatePickerWidgetOptions,
  'value' | 'enableTime' | 'timeOnly' | 'minDate' | 'maxDate' | 'pastYears' | 'futureYears' | 'formatValue' | 'onChange'>, TimePickerConstraints {
  readonly value?: string | null
  readonly formatValue?: ((value: string) => string) | null
  readonly onChange?: ((value: string | null, reason: DatePickerChangeReason) => void) | null
}

type TimeWidgetKey = Extract<typeof WIDGET_OPTION_KEYS[number], keyof TimePickerOptions>
const TIME_OPTION_KEYS = [
  ...WIDGET_OPTION_KEYS.filter((key): key is TimeWidgetKey =>
    !['enableTime', 'timeOnly', 'minDate', 'maxDate', 'pastYears', 'futureYears'].includes(key)),
  'minTime', 'maxTime',
] as const satisfies readonly (keyof TimePickerOptions)[]

function captureOptions(options: TimePickerOptions): TimePickerOptions {
  const snapshot: TimePickerOptions = {}
  for (const key of TIME_OPTION_KEYS) {
    if (key in options) Object.assign(snapshot, { [key]: options[key] })
  }
  return snapshot
}

function validateCallbacks(formatValue: TimePickerOptions['formatValue'], onChange: TimePickerOptions['onChange']): void {
  if (formatValue != null && typeof formatValue !== 'function') throw new TypeError('formatValue must be a function or null')
  if (onChange != null && typeof onChange !== 'function') throw new TypeError('onChange must be a function or null')
}

function widgetOptions(options: TimePickerOptions): DatePickerWidgetOptions & InternalWheelEvents {
  const { value: _value, minTime: _minTime, maxTime: _maxTime, formatValue, onChange, ...view } = options
  validateCallbacks(formatValue, onChange)
  return {
    placeholder: 'Select time', pickerLabel: 'Time picker', clearLabel: 'Clear time', ...view,
    ...timePickerDateOptions(options), timeOnly: true,
    [wheelChangeDetail]: (value, reason) => ({ value: value ? formatTimeValue(value) : null, reason }),
    formatValue: value => formatValue?.(formatTimeValue(value)) ?? formatTimeValue(value),
    onChange: (value, reason) => onChange?.(value ? formatTimeValue(value) : null, reason),
  }
}

export class TimePicker {
  readonly #widget: DatePicker
  constructor(host: HTMLElement, options: TimePickerOptions = {}) {
    const { value, ...settings } = captureOptions(options)
    this.#widget = new DatePicker(host, { ...widgetOptions(settings), value: value == null ? null : timeToDate(value) })
  }

  get element(): HTMLDivElement { return this.#widget.element }
  get isOpen(): boolean { return this.#widget.isOpen }
  get value(): string | null { const value = this.#widget.value; return value ? formatTimeValue(value) : null }
  set value(value: string | null) { this.setValue(value) }

  setValue(value: string | null): void { this.#widget.setValue(value === null ? null : timeToDate(value)) }

  update(options: Partial<TimePickerOptions>): void {
    // Resolve structural options inside the DatePicker's own mutation
    // revision, so a newer mutation from a getter wins without duplicating
    // effective settings or revision state in the adapter.
    this.#widget[updateWheelOptions](() => {
      const snapshot = captureOptions(options)
      const keys = new Set(Object.getOwnPropertyNames(snapshot))
      const { value, minTime, maxTime, now, minuteStep, formatValue, onChange, ...view } = snapshot
      validateCallbacks(formatValue, onChange)
      const converted = timePickerDateOptions({ ...(now !== undefined ? { now } : {}) })
      return {
        ...view,
        ...(keys.has('minTime') ? { minDate: timeToDate(minTime ?? '00:00') } : {}),
        ...(keys.has('maxTime') ? { maxDate: timeToDate(maxTime ?? '23:59') } : {}),
        ...(keys.has('minuteStep') ? { minuteStep: minuteStep ?? 1 } : {}),
        ...(keys.has('now') ? { now: converted.now } : {}),
        ...(keys.has('formatValue') ? { formatValue: (date: Date) => formatValue?.(formatTimeValue(date)) ?? formatTimeValue(date) } : {}),
        ...(keys.has('onChange') ? { onChange: (date: Date | null, reason: DatePickerChangeReason) => onChange?.(date ? formatTimeValue(date) : null, reason) } : {}),
        ...(value !== undefined ? { value: value === null ? null : timeToDate(value) } : {}),
      }
    })
  }

  open(): void { this.#widget.open() }
  close(): void { this.#widget.close() }
  toggle(): void { this.#widget.toggle() }
  focus(): void { this.#widget.focus() }
  clear(): void { this.#widget.clear() }
  selectNow(): void { this.#widget.selectNow() }
  destroy(): void { this.#widget.destroy() }
}

export { captureOptions as captureTimeWidgetOptions }
