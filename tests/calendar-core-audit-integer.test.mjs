import test from 'node:test'
import assert from 'node:assert/strict'
import {
  civilDayNumber, civilDayParts, civilWeekday, shiftCalendarMonth,
} from '../dist/core/calendar-selection.js'

test('civil dates preserve single-day precision at the safe integer boundary', () => {
  const maximum = Number.MAX_SAFE_INTEGER
  for (let offset = 0; offset < 8; offset += 1) {
    const ordinal = maximum - offset
    const expected = { year: 24660873954867, month: 1, day: 9 - offset }
    assert.deepEqual(civilDayParts(ordinal), expected)
    assert.equal(civilDayNumber(expected.year, expected.month, expected.day), ordinal)
  }
  const minimum = { year: -24660873950928, month: 12, day: 23 }
  assert.deepEqual(civilDayParts(Number.MIN_SAFE_INTEGER), minimum)
  assert.equal(civilDayNumber(minimum.year, minimum.month, minimum.day), Number.MIN_SAFE_INTEGER)
})

test('civil dates outside the safe ordinal range fail instead of returning a rounded day', () => {
  assert.throws(() => civilDayNumber(24660873954867, 1, 10), RangeError)
  assert.throws(() => civilDayNumber(-24660873950928, 12, 22), RangeError)
  assert.throws(() => civilDayNumber(Number.MAX_SAFE_INTEGER, 1, 1), RangeError)
  assert.throws(() => civilDayNumber(Number.MIN_SAFE_INTEGER, 1, 1), RangeError)
})

test('weekday calculation does not overflow for valid safe ordinals', () => {
  assert.equal(civilWeekday(Number.MAX_SAFE_INTEGER), 0)
  assert.equal(civilWeekday(Number.MAX_SAFE_INTEGER - 2), 5)
  assert.equal(civilWeekday(Number.MIN_SAFE_INTEGER), 1)
})

test('month shifts keep precision when a large year is cancelled by the delta', () => {
  assert.deepEqual(shiftCalendarMonth(750599937895082, 12, -Number.MAX_SAFE_INTEGER), { year: 0, month: 5 })
  assert.deepEqual(shiftCalendarMonth(750599937895082, 12, -100), { year: 750599937895074, month: 8 })
  assert.throws(() => shiftCalendarMonth(Number.MAX_SAFE_INTEGER, 1, 0), RangeError)
})
