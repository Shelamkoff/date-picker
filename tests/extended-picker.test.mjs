import test from 'node:test'
import assert from 'node:assert/strict'
import { CalendarSelectionController, parsePeriodValue, parseDateText, formatDateText, normalizeTimeValue, timeToDate } from '../dist/core.js'

test('adjacent month snapshots preserve selection, viewed month and listeners across a year boundary', () => {
  const picker = new CalendarSelectionController({ mode: 'range', now: () => new Date(2026, 11, 15, 12) })
  picker.select(new Date(2026, 11, 28, 12))
  const before = picker.getMonth(), value = picker.value
  let notifications = 0
  const stop = picker.subscribe(() => { notifications++ })
  const next = picker.getMonth(1)
  assert.deepEqual([next.year, next.month], [2027, 1])
  assert.deepEqual([picker.getMonth(-1).year, picker.getMonth(-1).month], [2026, 11])
  assert.deepEqual(picker.getMonth(), before)
  assert.deepEqual(picker.value, value)
  assert.equal(notifications, 0)
  for (const invalid of [NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => picker.getMonth(invalid), RangeError)
  stop()
})

test('time, period and editable date helpers expose validated canonical values', () => {
  assert.equal(normalizeTimeValue('09:30', { minuteStep: 15 }), '09:30')
  assert.throws(() => timeToDate('24:00'), RangeError)
  assert.equal(parsePeriodValue('7/2026', 'month'), '2026-07')
  assert.equal(parsePeriodValue('2026-13', 'month'), null)
  assert.equal(parsePeriodValue('0000', 'year'), null)
  const date = parseDateText('29.02.2028', 'dmy')
  assert.ok(date)
  assert.equal(formatDateText(date, 'iso'), '2028-02-29')
  assert.equal(parseDateText('29.02.2027', 'dmy'), undefined)
})

test('time constraints capture the clock callback at configuration time',async()=>{
 const {timePickerDateOptions,formatTimeValue}=await import('../dist/core/index.js')
 const options={now:()=>new Date(2026,6,14,9,30)}
 const captured=timePickerDateOptions(options)
 options.now=()=>new Date(2026,6,14,11,45)
 assert.equal(formatTimeValue(captured.now()),'09:30')
})
