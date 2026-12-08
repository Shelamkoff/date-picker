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

function widgetOptions(options: TimePickerOptions): DatePickerWidgetOptions & InternalWheelEvents {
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
  #options: TimePickerOptions

  constructor(host: HTMLElement, options: TimePickerOptions = {}) {
    this.#options = options
    this.#widget = new DatePicker(host, { ...widgetOptions(options), value: options.value == null ? null : timeToDate(options.value) })
  }

  get element(): HTMLDivElement { return this.#widget.element }
  get isOpen(): boolean { return this.#widget.isOpen }
  get value(): string | null { const value = this.#widget.value; return value ? formatTimeValue(value) : null }
  set value(value: string | null) { this.setValue(value) }

  setValue(value: string | null): void { this.#widget.setValue(value === null ? null : timeToDate(value)) }

  update(options: Partial<TimePickerOptions>): void {
    const next = { ...this.#options, ...options }
    this.#widget.update({
      ...widgetOptions(next),
      ...(options.value !== undefined ? { value: options.value === null ? null : timeToDate(options.value) } : {}),
    })
    this.#options = next
  }

  open(): void { this.#widget.open() }
  close(): void { this.#widget.close() }
  toggle(): void { this.#widget.toggle() }
  focus(): void { this.#widget.focus() }
  clear(): void { this.#widget.clear() }
  selectNow(): void { this.#widget.selectNow() }
  destroy(): void { this.#widget.destroy() }
}
