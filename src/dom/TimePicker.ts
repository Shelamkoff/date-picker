import type { DatePickerChangeReason } from '../core/types.js'
import { formatTimeValue, timePickerDateOptions, timeToDate, type TimePickerConstraints } from '../core/time.js'
import { DatePicker, type DatePickerWidgetOptions } from './DatePicker.js'
import { wheelChangeDetail, type InternalWheelEvents } from './change-event.js'

export interface TimePickerOptions extends Omit<DatePickerWidgetOptions,
  'value' | 'enableTime' | 'timeOnly' | 'minDate' | 'maxDate' | 'pastYears' | 'futureYears' | 'formatValue' | 'onChange'>, TimePickerConstraints {
  readonly value?: string | null
  readonly formatValue?: ((value: string) => string) | null
  readonly onChange?: ((value: string | null, reason: DatePickerChangeReason) => void) | null
}

function validateCallbacks(options: TimePickerOptions): void {
  if (options.formatValue != null && typeof options.formatValue !== 'function') throw new TypeError('formatValue must be a function or null')
  if (options.onChange != null && typeof options.onChange !== 'function') throw new TypeError('onChange must be a function or null')
}

function widgetOptions(options: TimePickerOptions): DatePickerWidgetOptions & InternalWheelEvents {
  validateCallbacks(options)
  const { value: _value, minTime: _minTime, maxTime: _maxTime, formatValue, onChange, ...view } = options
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
    const { value, ...settings } = options
    this.#widget = new DatePicker(host, { ...widgetOptions(settings), value: value == null ? null : timeToDate(value) })
  }

  get element(): HTMLDivElement { return this.#widget.element }
  get isOpen(): boolean { return this.#widget.isOpen }
  get value(): string | null { const value = this.#widget.value; return value ? formatTimeValue(value) : null }
  set value(value: string | null) { this.setValue(value) }

  setValue(value: string | null): void { this.#widget.setValue(value === null ? null : timeToDate(value)) }

  update(options: Partial<TimePickerOptions>): void {
    validateCallbacks(options)
    // DatePicker owns the effective settings and its mutation revision.
    // Forward only the requested patch; storing a second configuration would
    // let caller mutations or a superseded reentrant update restore old bounds.
    const { value, minTime, maxTime, now, minuteStep, formatValue, onChange, ...view } = options
    const converted = timePickerDateOptions({
      ...(now !== undefined ? { now } : {}),
    })
    this.#widget.update({
      ...view,
      ...(Object.hasOwn(options, 'minTime') ? { minDate: timeToDate(minTime ?? '00:00') } : {}),
      ...(Object.hasOwn(options, 'maxTime') ? { maxDate: timeToDate(maxTime ?? '23:59') } : {}),
      ...(Object.hasOwn(options, 'minuteStep') ? { minuteStep: minuteStep ?? 1 } : {}),
      ...(Object.hasOwn(options, 'now') ? { now: converted.now } : {}),
      ...(Object.hasOwn(options, 'formatValue') ? { formatValue: (date: Date) => formatValue?.(formatTimeValue(date)) ?? formatTimeValue(date) } : {}),
      ...(Object.hasOwn(options, 'onChange') ? { onChange: (date: Date | null, reason: DatePickerChangeReason) => onChange?.(date ? formatTimeValue(date) : null, reason) } : {}),
      ...(value !== undefined ? { value: value === null ? null : timeToDate(value) } : {}),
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
