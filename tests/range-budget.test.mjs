import test from 'node:test'
import assert from 'node:assert/strict'
import { CalendarSelectionController, localDate } from '../dist/core/index.js'

test('range budget rejects long spans before evaluating their interior', () => {
  let checks = 0
  const start = localDate(2026, 0, 1)
  const end = localDate(2026, 0, 11)
  const picker = new CalendarSelectionController({ mode: 'range', rangeValidationBudget: 10,
    disabledDate: () => { checks++; return false } }, { start, end: null })
  checks = 0
  picker.hover(end)
  assert.equal(checks, 0)
  assert.equal(picker.select(end), false)
  assert.ok(checks <= 1)
  assert.deepEqual(picker.value, { start, end: null })
  assert.throws(() => picker.setValue({ start, end }), RangeError)
  picker.update({ rangeValidationBudget: 11 })
  assert.equal(picker.select(end), true)
  assert.deepEqual(picker.value, { start, end })
})

test('the default budget rejects extreme ranges and may be configured', () => {
  const start = localDate(1, 0, 1)
  const end = localDate(9999, 11, 31)
  const picker = new CalendarSelectionController({ mode: 'range' }, { start, end: null })
  assert.equal(picker.select(end), false)
  assert.throws(() => picker.update({ rangeValidationBudget: 0 }), RangeError)
  assert.throws(() => picker.update({ rangeValidationBudget: Infinity }), RangeError)
})
