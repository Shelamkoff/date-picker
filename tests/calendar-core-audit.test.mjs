import test from 'node:test'
import assert from 'node:assert/strict'
import { CalendarSelectionController } from '../dist/core/calendar-selection.js'

function date(year, month, day) {
  const value = new Date(0)
  value.setHours(12, 0, 0, 0)
  value.setFullYear(year, month - 1, day)
  return value
}

const civil = value => [value.getFullYear(), value.getMonth() + 1, value.getDate()]

test('unlimited ranges accept an interval longer than a century in either direction', () => {
  const start = date(1900, 1, 1)
  const end = date(2100, 1, 1)
  // Apia's skipped day is deliberately excluded here; the timezone regression
  // below covers the requirement that ranges cannot cross that day.
  const options = { mode: 'range', now: () => start }
  if (process.env.TZ === 'Pacific/Apia') {
    start.setFullYear(1700)
    end.setFullYear(1900)
  }
  const picker = new CalendarSelectionController(options)

  assert.equal(picker.select(end), true)
  assert.equal(picker.select(start), true, 'the absence of maxRangeDays must mean no hidden span limit')
  assert.deepEqual(civil(picker.value.start), civil(start))
  assert.deepEqual(civil(picker.value.end), civil(end))

  picker.setValue({ start: end, end: start })
  assert.deepEqual(civil(picker.value.start), civil(start))
  assert.deepEqual(civil(picker.value.end), civil(end))
})

test('explicit range limits still reject long intervals without committing or emitting', () => {
  const start = date(2026, 1, 1)
  const end = date(2026, 1, 10)
  const picker = new CalendarSelectionController({ mode: 'range', maxRangeDays: 5 }, { start, end: null })
  const events = []
  picker.subscribe(event => events.push(event))

  assert.equal(picker.select(end), false)
  assert.throws(() => picker.setValue({ start, end }), RangeError)
  assert.deepEqual(civil(picker.value.start), civil(start))
  assert.equal(picker.value.end, null)
  assert.deepEqual(events, [])
})

test('long ranges still validate disabledDate on interior days', () => {
  const start = date(1700, 1, 1)
  const end = date(1900, 1, 1)
  let inspectedLateDay = false
  const picker = new CalendarSelectionController({
    mode: 'range', now: () => start,
    disabledDate: value => {
      if (value.getFullYear() === 1899 && value.getMonth() === 11 && value.getDate() === 31) {
        inspectedLateDay = true
        return true
      }
      return false
    },
  })
  assert.equal(picker.select(start), true)

  assert.equal(picker.select(end), false)
  assert.equal(inspectedLateDay, true, 'validation must reach every interior day, including after the former hidden limit')
  assert.equal(picker.value.end, null)
})

test('range checks preserve civil days across DST transitions', () => {
  const start = date(2026, 3, 1)
  const end = date(2026, 4, 15)
  const picker = new CalendarSelectionController({ mode: 'range' })

  assert.equal(picker.select(start), true)
  assert.equal(picker.select(end), true)
  assert.deepEqual(civil(picker.value.start), civil(start))
  assert.deepEqual(civil(picker.value.end), civil(end))
})

test('a range still rejects a skipped local day without disabledDate', { skip: process.env.TZ !== 'Pacific/Apia' }, () => {
  const picker = new CalendarSelectionController({ mode: 'range' })

  assert.equal(picker.select(date(2011, 12, 29)), true)
  assert.equal(picker.select(date(2011, 12, 31)), false)
  assert.equal(picker.value.end, null)
})

test('ranges remain selectable at both representable Date boundaries', () => {
  const limit = 8_640_000_000_000_000
  const twoDays = 2 * 86_400_000
  for (const [start, end] of [
    [new Date(-limit), new Date(-limit + twoDays)],
    [new Date(limit - twoDays), new Date(limit)],
  ]) {
    const picker = new CalendarSelectionController({ mode: 'range', minDate: start, maxDate: end })

    assert.equal(picker.select(start), true)
    assert.equal(picker.select(end), true)
    assert.deepEqual(civil(picker.value.start), civil(start))
    assert.deepEqual(civil(picker.value.end), civil(end))
  }
})

for (const operation of ['setValue', 'select']) {
  test(`${operation} rolls back when a different day of the target month throws`, () => {
    const selected = date(2026, 10, 9)
    const picker = new CalendarSelectionController({
      now: () => selected,
      disabledDate: candidate => {
        if (candidate.getMonth() === 10 && candidate.getDate() === 20) throw new Error('november predicate failed')
        return false
      },
    }, selected)
    const events = []
    picker.subscribe(event => events.push(event))

    assert.throws(() => picker[operation](date(2026, 11, 5)), /november predicate failed/)
    assert.deepEqual(civil(picker.value), civil(selected), 'the previous selection must survive a rejected month')
    assert.equal(picker.month, 10)
    assert.equal(picker.getMonth().month, 10, 'the previous snapshot must remain readable')
    assert.deepEqual(events, [], 'an unsuccessful value change must not reach subscribers')

    picker.update({ disabledDate: null })
    picker[operation](date(2026, 11, 5))
    assert.deepEqual(civil(picker.value), [2026, 11, 5])
    assert.equal(picker.getMonth().month, 11)
  })
}

test('a failed range completion restores the pending range and its preview', () => {
  const start = date(2026, 10, 9)
  const picker = new CalendarSelectionController({
    mode: 'range', now: () => start,
    disabledDate: candidate => {
      if (candidate.getMonth() === 10 && candidate.getDate() === 20) throw new Error('november predicate failed')
      return false
    },
  }, { start, end: null })
  picker.hover(date(2026, 10, 12))
  const preview = picker.getMonth().days.filter(day => day.preview).map(day => day.day)
  const events = []
  picker.subscribe(event => events.push(event))

  assert.throws(() => picker.select(date(2026, 11, 5)), /november predicate failed/)
  assert.equal(picker.value.end, null)
  assert.equal(picker.isRangePending, true)
  assert.equal(picker.month, 10)
  assert.deepEqual(picker.getMonth().days.filter(day => day.preview).map(day => day.day), preview)
  assert.deepEqual(events, [])
})

test('a calendar predicate cannot mutate its controller during validation', () => {
  let picker
  let nested = false
  const initial = new Date(2026, 6, 14)
  picker = new CalendarSelectionController({
    disabledDate() {
      if (nested) picker.clear()
      return false
    },
  }, initial)
  const events = []
  picker.subscribe(event => events.push(event))
  nested = true
  assert.throws(() => picker.select(new Date(2026, 6, 15)), /must not mutate/)
  assert.equal(picker.value.getDate(), 14)
  assert.deepEqual(events, [])
  nested = false
  assert.equal(picker.select(new Date(2026, 6, 15)), true)
  assert.equal(picker.value.getDate(), 15)
})
test('calendar clock callback recursion is rejected and does not leave a stuck guard', () => {
  let picker, nested = false
  picker = new CalendarSelectionController({now() {
    if (nested) picker.getMonth()
    return new Date(2026, 6, 14)
  }})
  nested = true
  assert.throws(()=>picker.getMonth(),/must not mutate or recursively evaluate/)
  nested = false
  assert.equal(picker.getMonth().month,7)
})

test('long range validation cache follows timezone changes and never caches predicates', () => {
  const previousZone = process.env.TZ
  try {
    process.env.TZ = 'UTC'
    const picker = new CalendarSelectionController({mode:'range'}, {start:new Date(2011,10,1),end:null})
    picker.hover(new Date(2012,0,10))
    assert.ok(picker.getMonth().days.some(day=>day.preview))
    process.env.TZ = 'Pacific/Apia'
    assert.equal(picker.select(new Date(2012,0,10)), false)
    assert.equal(picker.value.end, null)
    let blocked = false
    const dynamic = new CalendarSelectionController({mode:'range',disabledDate:date=>blocked&&date.getDate()===15},
      {start:new Date(2026,0,1),end:null})
    dynamic.hover(new Date(2026,2,1))
    blocked = true
    assert.equal(dynamic.select(new Date(2026,2,1)), false)
    assert.equal(dynamic.value.end,null)
  } finally {
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
  }
})

test('a failed month read cannot publish or replace the current range preview', () => {
  const start = date(2026, 10, 9)
  let failing = false
  const picker = new CalendarSelectionController({
    mode: 'range', now: () => start,
    disabledDate(candidate) {
      if (failing && candidate.getDate() === 20) throw new Error('unavailable cell')
      return false
    },
  }, { start, end: null })
  const preview = () => picker.getMonth().days.filter(cell => cell.preview).map(cell => cell.day)
  picker.hover(date(2026, 10, 10))
  const events = []
  picker.subscribe(event => events.push(event))
  failing = true
  assert.throws(() => picker.hover(date(2026, 10, 12)), /unavailable cell/)
  failing = false
  assert.deepEqual(events, [])
  assert.deepEqual(preview(), [9, 10])
  picker.hover(date(2026, 10, 12))
  assert.deepEqual(preview(), [9, 10, 11, 12])
  assert.deepEqual(events, [{ type: 'state', reason: 'hover' }])
})
