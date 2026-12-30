import { DatePicker, type DatePickerWidgetOptions } from './DatePicker.js'
import { CalendarDatePicker, type CalendarDatePickerOptions } from './CalendarDatePicker.js'
import { TimePicker, type TimePickerOptions } from './TimePicker.js'

export type DatePickerView = 'wheel' | 'calendar' | 'time'
export type WheelPickerConfiguration = DatePickerWidgetOptions & { readonly view?: 'wheel' }
export type CalendarPickerConfiguration = CalendarDatePickerOptions & { readonly view: 'calendar' }
export type TimePickerConfiguration = TimePickerOptions & { readonly view: 'time' }

export function createDatePickerWidget(host: HTMLElement, options: CalendarPickerConfiguration): CalendarDatePicker
export function createDatePickerWidget(host: HTMLElement, options: TimePickerConfiguration): TimePicker
export function createDatePickerWidget(host: HTMLElement, options?: WheelPickerConfiguration): DatePicker
export function createDatePickerWidget(host: HTMLElement, options: WheelPickerConfiguration | CalendarPickerConfiguration | TimePickerConfiguration = {}): DatePicker | CalendarDatePicker | TimePicker {
  const { view } = options
  if (view === 'calendar') return new CalendarDatePicker(host, options)
  if (view === 'time') return new TimePicker(host, options)
  return new DatePicker(host, options)
}
