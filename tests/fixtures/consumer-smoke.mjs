import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { DatePicker, CalendarDatePicker, createDatePickerWidget, TimePicker, PeriodPicker, createPeriodPicker, createDatePickerInput } from '@shelamkoff/date-picker'
import { createDatePicker, CalendarSelectionController } from '@shelamkoff/date-picker/core'
assert.equal(typeof globalThis.document, 'undefined')
assert.equal(typeof DatePicker, 'function')
assert.equal(typeof CalendarDatePicker, 'function')
assert.equal(typeof createDatePickerWidget, 'function')
for (const api of [TimePicker, PeriodPicker, createPeriodPicker, createDatePickerInput]) assert.equal(typeof api, 'function')
const wheel = createDatePicker({ now: () => new Date(2026, 10, 7) })
assert.equal(wheel.value, null)
wheel.open()
assert.equal(wheel.select('day', 8), true)
assert.equal(wheel.value.getDate(), 8)
const calendar = new CalendarSelectionController({ mode: 'range' })
calendar.select(new Date(2026, 10, 7))
calendar.select(new Date(2026, 10, 10))
assert.equal(calendar.value.end.getDate(), 10)
const require = createRequire(import.meta.url)
assert.match(readFileSync(require.resolve('@shelamkoff/date-picker/style.css'), 'utf8'), /sdp-datepicker/)

// DateTime and bounded text parsing must work from the installed archive,
// without access to the source repository or any development dependencies.
const { normalizeTimeValue, parseDateText, normalizeBounds, formatDateText, parsePeriodValue } = await import('@shelamkoff/date-picker/core')
const seed = new Date(2026, 6, 14, 9, 30)
const dateTime = createDatePicker({ enableTime: true, minuteStep: 15, now: () => new Date(seed) }, seed)
dateTime.open()
assert.equal(dateTime.select('minute', 45), true)
assert.equal(formatDateText(dateTime.value, 'iso', true), '2026-07-14T09:45')
assert.equal(normalizeTimeValue('09:31', { minuteStep: 15 }), '09:30')
assert.equal(parsePeriodValue('7/2026', 'month'), '2026-07')
const previousZone = process.env.TZ
try {
  process.env.TZ = 'America/New_York'
  const lateOnly = normalizeBounds(new Date('2024-11-03T06:00:00Z'), new Date('2024-11-03T06:59:00Z'), true)
  assert.equal(parseDateText('2024-11-03T01:45', 'iso', true, null, lateOnly).toISOString(), '2024-11-03T06:45:00.000Z')
  assert.equal(parseDateText('2024-03-10T02:30', 'iso', true), undefined)
} finally {
  if (previousZone === undefined) delete process.env.TZ
  else process.env.TZ = previousZone
}
