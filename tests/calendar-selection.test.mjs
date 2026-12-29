import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CalendarSelectionController, civilDayNumber, civilDayParts, civilWeekday,
  shiftCalendarMonth,
} from '../dist/core/calendar-selection.js'

function date(year, month, day, hour = 12) {
  const value = new Date(0)
  value.setHours(12, 0, 0, 0)
  value.setFullYear(year, month - 1, day)
  value.setHours(hour, 0, 0, 0)
  return value
}
const day = value => [value.getFullYear(), value.getMonth() + 1, value.getDate()]

test('Gregorian ordinal round trips without relying on Date.UTC years 0..99', () => {
  for (const year of [-271000, -400, -1, 0, 1, 4, 99, 100, 1900, 2000, 2026, 2400, 275000]) {
    for (let month = 1; month <= 12; month += 1) {
      for (const last of [1, 28]) {
        const ordinal = civilDayNumber(year, month, last)
        assert.deepEqual(civilDayParts(ordinal), { year, month, day: last })
      }
    }
  }
  assert.equal(civilWeekday(civilDayNumber(1970, 1, 1)), 4)
  assert.equal(civilWeekday(civilDayNumber(2026, 10, 9)), 5)
  assert.deepEqual(shiftCalendarMonth(2026, 1, -1), { year: 2025, month: 12 })
  assert.deepEqual(shiftCalendarMonth(0, 1, -1), { year: -1, month: 12 })
})

test('single selection normalizes days, clones inputs, and suppresses unchanged selections', () => {
  const initial = date(2026, 10, 8, 19)
  const picker = new CalendarSelectionController({ now: () => date(2026, 10, 9) }, initial)
  assert.deepEqual(day(picker.value), [2026, 10, 8])
  initial.setDate(1)
  assert.deepEqual(day(picker.value), [2026, 10, 8])
  const events = []
  picker.subscribe(event => { if (event.type === 'change') events.push(event) })
  assert.equal(picker.select(date(2026, 10, 8)), false)
  assert.equal(picker.select(date(2026, 10, 9)), true)
  assert.equal(events.length, 1)
  picker.value.setDate(2)
  assert.deepEqual(day(picker.value), [2026, 10, 9])
  assert.equal(picker.clear(), true)
  assert.equal(picker.clear(), false)
  assert.equal(picker.value, null)
  assert.deepEqual(events.map(event => event.reason), ['select', 'clear'])
})

test('range selection supports reversed endpoints, preview, min/max lengths and disabled days', () => {
  const picker = new CalendarSelectionController({
    mode: 'range', minRangeDays: 2, maxRangeDays: 8,
    disabledDate: value => value.getDate() === 15,
    now: () => date(2026, 10, 9),
  })
  assert.equal(picker.select(date(2026, 10, 12)), true)
  assert.equal(picker.isRangePending, true)
  assert.equal(picker.select(date(2026, 10, 12)), false)
  assert.equal(picker.select(date(2026, 10, 16)), false, 'cannot cross a disabled day')
  picker.hover(date(2026, 10, 14))
  assert.equal(picker.getMonth().days.find(item => item.day === 13 && !item.outside).preview, true)
  assert.equal(picker.select(date(2026, 10, 10)), true)
  assert.deepEqual(day(picker.value.start), [2026, 10, 10])
  assert.deepEqual(day(picker.value.end), [2026, 10, 12])
  assert.equal(picker.isRangePending, false)
  assert.equal(picker.select(date(2026, 10, 20)), true, 'third selection restarts range')
  assert.equal(picker.value.end, null)
  assert.equal(picker.select(date(2026, 10, 30)), false, 'maximum inclusive span enforced')
  assert.throws(() => picker.setValue({ start: date(2026, 10, 12), end: date(2026, 10, 16) }), RangeError)
})

test('multiple selection toggles, sorts, deduplicates and respects maxSelections', () => {
  const picker = new CalendarSelectionController({ mode: 'multiple', maxSelections: 2 }, [])
  assert.equal(picker.select(date(2026, 1, 9)), true)
  assert.equal(picker.select(date(2026, 1, 3)), true)
  assert.deepEqual(picker.value.map(item => item.getDate()), [3, 9])
  assert.equal(picker.select(date(2026, 1, 10)), false)
  assert.equal(picker.select(date(2026, 1, 9)), true)
  assert.deepEqual(picker.value.map(item => item.getDate()), [3])
  picker.setValue([date(2026, 1, 3), date(2026, 1, 3)])
  assert.equal(picker.value.length, 1)
  assert.throws(() => picker.setValue([date(2026, 1, 1), date(2026, 1, 2), date(2026, 1, 3)]), RangeError)
})

test('min/max bounds are date-inclusive, and navigation respects month bounds', () => {
  const picker = new CalendarSelectionController({
    minDate: date(2026, 5, 10, 23), maxDate: date(2026, 6, 20, 1),
    now: () => date(2026, 5, 10), fixedWeeks: true,
  })
  assert.equal(picker.isSelectable(date(2026, 5, 10, 0)), true)
  assert.equal(picker.isSelectable(date(2026, 5, 9)), false)
  assert.equal(picker.canNavigate(-1), false)
  assert.equal(picker.navigate(1), true)
  assert.equal(picker.navigate(1), false)
  assert.equal(picker.getMonth().days.length, 42)
  assert.ok(picker.getMonth().days.every(item => typeof item.disabled === 'boolean'))
  picker.select(date(2026, 6, 15))
  picker.update({ maxDate: date(2026, 6, 10) })
  assert.equal(picker.value, null, 'selection removed if constraints change')
})

test('calendar bounds and month cells follow the current local timezone', () => {
  const previousZone = process.env.TZ
  try {
    process.env.TZ = 'UTC'
    const picker = new CalendarSelectionController({
      minDate: new Date('2026-10-15T00:30:00Z'),
      maxDate: new Date('2026-10-16T00:30:00Z'),
      now: () => date(2026, 10, 15),
    })
    const availableDays = () => picker.getMonth().days
      .filter(day => !day.disabled)
      .map(day => day.day)
    assert.deepEqual(availableDays(), [15, 16])
    assert.equal(picker.isSelectable(date(2026, 10, 14)), false)

    process.env.TZ = 'America/New_York'
    assert.deepEqual(availableDays(), [14, 15])
    assert.equal(picker.isSelectable(date(2026, 10, 14)), true)
    assert.equal(picker.isSelectable(date(2026, 10, 16)), false)
  }
  finally {
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
  }
})

test('rejected inputs do not corrupt state or change the mode', () => {
  const picker = new CalendarSelectionController({ mode: 'range' })
  assert.throws(() => picker.setValue(new Date()), TypeError)
  assert.throws(() => picker.setValue({ start: null, end: new Date() }), RangeError)
  assert.throws(() => picker.update({ mode: 'multiple' }), RangeError)
  assert.equal(picker.mode, 'range')
  assert.deepEqual(picker.value, { start: null, end: null })
})

test('skipped civil days in Pacific/Apia cannot be selected', () => {
  if (process.env.TZ !== 'Pacific/Apia') return
  const picker = new CalendarSelectionController({ now: () => date(2011, 12, 29) })
  const days = picker.getMonth().days
  const skipped = days.find(value => value.year === 2011 && value.month === 12 && value.day === 30)
  assert.equal(skipped?.disabled, true)
})


test('range cannot cover a skipped civil day, even without disabledDate callback', () => {
  if (process.env.TZ !== 'Pacific/Apia') return
  const picker = new CalendarSelectionController({ mode: 'range' })
  assert.equal(picker.select(date(2011, 12, 29)), true)
  assert.equal(picker.select(date(2011, 12, 31)), false)
  assert.deepEqual(day(picker.value.start), [2011, 12, 29])
  assert.equal(picker.value.end, null)
})

test('initial and updated month are clamped to the allowed month interval', () => {
  const picker = new CalendarSelectionController({ minDate: date(2040, 4, 3), maxDate: date(2040, 5, 15), now: () => date(2026, 10, 9) })
  assert.equal(picker.year, 2040)
  assert.equal(picker.month, 4)
  assert.equal(picker.canNavigate(-1), false)
  picker.update({ minDate: date(2050, 2, 10), maxDate: date(2050, 4, 15) })
  assert.equal(picker.year, 2050)
  assert.equal(picker.month, 2)
  assert.equal(picker.canNavigate(1), true)
})

test('configuration errors from disabledDate propagate without losing current selection', () => {
  const selected = date(2026, 10, 9)
  const picker = new CalendarSelectionController({ now: () => selected }, selected)
  const events = []
  picker.subscribe(event => events.push(event))
  assert.throws(() => picker.update({ disabledDate: () => { throw new Error('callback failed') } }), /callback failed/)
  assert.deepEqual(day(picker.value), [2026, 10, 9])
  assert.equal(picker.isSelectable(selected), true, 'previous options remain in force')
  assert.deepEqual(events, [], 'failed update does not emit events')
  assert.throws(() => picker.update({ disabledDate: () => { throw new RangeError('app error') } }), /app error/)
  assert.deepEqual(day(picker.value), [2026, 10, 9])
  picker.update({ disabledDate: () => true })
  assert.equal(picker.value, null, 'genuinely excluded values are cleared on options change')
})

test('latest representable ECMAScript instant remains selectable as a civil day', () => {
  if (process.env.TZ !== 'UTC') return
  const maximum = new Date(8_640_000_000_000_000)
  const picker = new CalendarSelectionController({
    minDate: maximum, maxDate: maximum, now: () => maximum,
  })
  assert.equal(picker.isSelectable(maximum), true)
  assert.equal(picker.select(maximum), true)
  assert.equal(picker.value.getTime(), maximum.getTime())
  const available = picker.getMonth().days.find(value => value.year === 275760 && value.month === 9 && value.day === 13)
  assert.equal(available?.disabled, false)
})

test('combined options and explicit value updates are atomic', () => {
  const current = date(2026, 10, 10)
  const minimum = date(2026, 10, 15)
  const picker = new CalendarSelectionController({ now: () => current }, current)
  const events = []
  picker.subscribe(event => events.push(event))
  assert.throws(() => picker.update({ minDate: minimum }, { value: current }), /disabled or out-of-bounds/)
  assert.deepEqual(day(picker.value), [2026, 10, 10], 'rejected value must not clear current selection')
  assert.equal(picker.isSelectable(current), true, 'rejected options must not leak')
  assert.deepEqual(events, [], 'failed transaction must not emit events')
  picker.update({ minDate: minimum }, { value: date(2026, 10, 16) })
  assert.deepEqual(day(picker.value), [2026, 10, 16])
  assert.equal(picker.isSelectable(current), false)
  assert.equal(picker.month, 10)
})

test('today action availability follows constraints and disabled dates', () => {
  const today = date(2026, 10, 9)
  const picker = new CalendarSelectionController({
    now: () => today, minDate: date(2026, 10, 10),
  })
  assert.equal(picker.canSelectToday(), false, 'today is out of bounds')
  assert.equal(picker.selectToday(), false)
  picker.update({ minDate: date(2026, 10, 1) })
  assert.equal(picker.canSelectToday(), true)
  picker.update({ disabledDate: day => day.getDate() === 9 })
  assert.equal(picker.canSelectToday(), false, 'disabledDate applies to today action')
  picker.update({ disabledDate: null })
  assert.equal(picker.canSelectToday(), true)
})

test('today action cannot exceed multiple selection limit or complete an invalid range', () => {
  const today = date(2026, 10, 9)
  const multi = new CalendarSelectionController({
    mode: 'multiple', maxSelections: 1, now: () => today,
  }, [date(2026, 10, 8)])
  assert.equal(multi.canSelectToday(), false, 'maximum selections prevents adding today')
  assert.equal(multi.selectToday(), false)
  multi.setValue([today])
  assert.equal(multi.canSelectToday(), true, 'selecting an already chosen today can toggle it off')
  assert.equal(multi.selectToday(), true)
  assert.deepEqual(multi.value, [])

  const range = new CalendarSelectionController({
    mode: 'range', minRangeDays: 3, now: () => today,
  })
  assert.equal(range.select(date(2026, 10, 8)), true)
  assert.equal(range.canSelectToday(), false, 'today cannot complete a too-short range')
  assert.equal(range.selectToday(), false)
  range.setValue({ start: date(2026, 10, 7), end: null })
  assert.equal(range.canSelectToday(), true)
  assert.equal(range.selectToday(), true)
  assert.deepEqual(day(range.value.end), [2026, 10, 9])
})

test('a throwing disabledDate callback on an unselected month cannot partially apply options', () => {
  const fixed = date(2026, 10, 9)
  const picker = new CalendarSelectionController({ now: () => fixed })
  const events = []
  picker.subscribe(event => events.push(event))
  assert.throws(() => picker.update({
    disabledDate: value => {
      if (value.getDate() === 20 && value.getMonth() === 9) throw new Error('bad predicate')
      return false
    },
  }), /bad predicate/)
  assert.equal(picker.value, null)
  assert.equal(picker.isSelectable(date(2026, 10, 20)), true, 'previous disabledDate must be restored')
  assert.equal(picker.getMonth().month, 10)
  assert.deepEqual(events, [])
  picker.update({ disabledDate: day => day.getDate() === 20 })
  assert.equal(picker.isSelectable(date(2026, 10, 20)), false)
})

test('navigation rolls back the visible month if disabledDate throws', () => {
  const today = date(2026, 10, 9)
  const controller = new CalendarSelectionController({
    now: () => today,
    disabledDate: candidate => {
      if (candidate.getMonth() === 10 && candidate.getDate() === 20) throw new Error('november predicate error')
      return false
    },
  })
  const events = []
  controller.subscribe(event => events.push(event))
  assert.equal(controller.month, 10)
  assert.throws(() => controller.navigate(1), /november predicate error/)
  assert.equal(controller.month, 10, 'failed navigation must restore previous month')
  assert.equal(controller.getMonth().month, 10)
  assert.deepEqual(events, [], 'failed navigation must not emit state change')
  controller.update({ disabledDate: null })
  assert.equal(controller.navigate(1), true)
  assert.equal(controller.month, 11)
})

test('clearing a range rolls back its selection and preview when the visible month fails to render', () => {
  let failing = false
  const picker = new CalendarSelectionController({
    mode: 'range', now: () => date(2026, 8, 1),
    disabledDate(candidate) {
      if (failing && candidate.getDate() === 20) throw new Error('unavailable calendar')
      return false
    },
  })
  picker.select(date(2026, 8, 6))
  picker.hover(date(2026, 8, 9))
  const before = picker.getMonth(), value = picker.value, events = []
  picker.subscribe(event => {
    events.push(event.reason)
    picker.getMonth()
  })
  failing = true
  assert.throws(() => picker.clear(), /unavailable calendar/)
  failing = false
  assert.deepEqual(picker.value, value)
  assert.deepEqual(picker.getMonth(), before)
  assert.deepEqual(events, [])
  assert.equal(picker.clear(), true)
  assert.deepEqual(events, ['clear'])
})

test('multiple selection snapshots all dates before disabledDate can change the input', () => {
  const values = [date(2026, 4, 2), date(2026, 4, 4)]
  const picker = new CalendarSelectionController({
    mode: 'multiple',
    disabledDate() {
      values[1].setDate(20)
      if (values.length === 2) values.push(date(2026, 4, 9))
      return false
    },
  })
  picker.setValue(values)
  assert.deepEqual(picker.value.map(day), [[2026, 4, 2], [2026, 4, 4]])
})

test('range validation cannot change the pending end date through a caller reference', () => {
  const end = date(2026, 4, 4)
  const picker = new CalendarSelectionController({
    mode: 'range',
    disabledDate() { end.setDate(20); return false },
  })
  picker.setValue({ start: date(2026, 4, 2), end })
  assert.deepEqual(day(picker.value.end), [2026, 4, 4])
})

test('calendar configuration applies one snapshot of accessor-backed constraints', () => {
  let minReads = 0
  let maxReads = 0
  const picker = new CalendarSelectionController({
    get minDate() { return ++minReads === 1 ? date(2026, 5, 5) : null },
    get maxDate() { return ++maxReads === 1 ? date(2026, 5, 9) : null },
  })
  assert.equal(picker.isSelectable(date(2026, 5, 4)), false)
  assert.equal(picker.isSelectable(date(2026, 5, 10)), false)
  assert.equal(picker.isSelectable(date(2026, 5, 7)), true)
  assert.deepEqual([minReads, maxReads], [1, 1])
})

test('updating the calendar does not reread a one-shot predicate or selection limit', () => {
  const picker = new CalendarSelectionController({ mode: 'multiple' })
  const results = [1, null]
  const predicates = [date => date.getDate() === 10, null]
  picker.update({
    get maxSelections() { return results.shift() },
    get disabledDate() { return predicates.shift() },
  })
  assert.equal(picker.select(date(2026, 5, 10)), false)
  assert.equal(picker.select(date(2026, 5, 11)), true)
  assert.equal(picker.select(date(2026, 5, 12)), false)
})

test('calendar snapshots date limits before a later option can mutate them', () => {
  const minimum = date(2026, 5, 5)
  const picker = new CalendarSelectionController({
    minDate: minimum,
    get disabledDate() { minimum.setDate(1); return null },
  })
  assert.equal(picker.isSelectable(date(2026, 5, 4)), false)
})
