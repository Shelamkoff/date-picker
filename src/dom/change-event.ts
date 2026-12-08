import type { DatePickerChangeReason } from '../core/types.js'

// Internal adaptation only: a wrapper's DOM event must describe its public
// value, not the Date used by the wheel engine. Null suppresses a duplicate.
export const wheelChangeDetail = Symbol('wheel-change-detail')
export const suppressPeriodEvent = Symbol('suppress-period-event')
export type WheelChangeDetailMapper = (value: Date | null, reason: DatePickerChangeReason) => { value: unknown; reason: string } | null
export type InternalWheelEvents = { readonly [wheelChangeDetail]?: WheelChangeDetailMapper }
export type InternalPeriodEvents = { readonly [suppressPeriodEvent]?: boolean }

export function dispatchPickerChange(host: HTMLElement, detail: { value: unknown; reason: string }): void {
  const EventConstructor = host.ownerDocument.defaultView?.CustomEvent ?? globalThis.CustomEvent
  if (EventConstructor) host.dispatchEvent(new EventConstructor('date-picker-change', { bubbles: true, composed: true, detail }))
}
