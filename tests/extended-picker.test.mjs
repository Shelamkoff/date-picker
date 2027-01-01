import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dateToParts, CalendarSelectionController, parsePeriodValue, parseDateText, formatDateText,
  normalizeTimeValue, timeToDate, formatTimeValue, rangeIntersects, clampDate,
  startOfDay, floorToMinute, ceilToMinute,
} from '../dist/core.js'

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

test('invalid times cannot be formatted or parsed through implicit coercion', () => {
  assert.throws(() => formatTimeValue(new Date(NaN)), RangeError)
  assert.throws(() => timeToDate(['09:30']), RangeError)
  assert.equal(formatTimeValue(timeToDate('00:00')), '00:00')
  assert.equal(formatTimeValue(timeToDate('23:59')), '23:59')
})

test('inverted or invalid intervals cannot intersect or clamp to a bogus endpoint', () => {
  const a = new Date(1000), b = new Date(2000)
  assert.equal(rangeIntersects(b, a, { min: null, max: null }), false)
  for (const bounds of [{ min: b, max: a }, { min: new Date(NaN), max: null }, { min: null, max: new Date(NaN) }]) {
    assert.equal(rangeIntersects(a, b, bounds), false)
    assert.throws(() => clampDate(a, bounds), RangeError)
  }
  assert.equal(rangeIntersects(a, b, { min: b, max: b }), true)
  assert.equal(rangeIntersects(a, a, { min: b, max: null }), false)
  assert.equal(clampDate(a, { min: b, max: b }).getTime(), b.getTime())
})

test('range selection validates and stores the same supplied endpoints', () => {
  const controller = new CalendarSelectionController({ mode: 'range' })
  const first = new Date(2026, 4, 1, 12), last = new Date(2026, 4, 2, 12)
  let starts = 0, ends = 0
  controller.setValue({
    get start() { return ++starts === 1 ? first : null },
    get end() { return ++ends === 1 ? last : null },
  })
  assert.deepEqual([starts, ends], [1, 1])
  assert.deepEqual([controller.value.start.getDate(), controller.value.end.getDate()], [1, 2])
})

test('time formatting reads the native clock fields of a valid Date', () => {
  const value = new Date(2024, 1, 29, 13, 45)
  value.getHours = () => 24
  value.getMinutes = () => 60
  assert.equal(formatTimeValue(value), '13:45')
})

test('civil date parts come from the supplied instant even on a Date subclass', () => {
  class CustomDate extends Date {
    getMonth() { return 12 }
    getDate() { return 31 }
  }
  assert.deepEqual(dateToParts(new CustomDate(2024, 1, 29, 13, 45)),
    { year: 2024, month: 2, day: 29, hour: 13, minute: 45 })
})

test('startOfDay uses the same civil day as dateToParts for a custom Date', () => {
  const date = new Date(2024, 1, 29, 13, 45)
  date.getFullYear = () => 2023
  assert.deepEqual(startOfDay(date), new Date(2024, 1, 29))
})

test('minute rounding uses the instant even when local second getters are shadowed', () => {
  const date = new Date(2024, 1, 29, 23, 59, 45, 50)
  date.getSeconds = date.getMilliseconds = () => 0
  assert.deepEqual(floorToMinute(date), new Date(2024, 1, 29, 23, 59))
  assert.deepEqual(ceilToMinute(date), new Date(2024, 2, 1))
})

test('clamping and intersection compare real instants for both values and bounds', () => {
  const early = new Date(100)
  const late = new Date(200)
  early.getTime = () => 300
  const limits = { min: early, max: late }
  assert.equal(rangeIntersects(early, late, limits), true)
  assert.deepEqual(clampDate(new Date(50), limits), new Date(100))
  assert.equal(rangeIntersects(early, early, { min: late, max: null }), false)
  assert.deepEqual(clampDate(early, { min: late, max: null }), late)
  assert.throws(() => clampDate(late, { min: late, max: early }), RangeError)
})
