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

test('the budget is opt-in and can be removed without imposing a hidden range limit', () => {
  const start = localDate(1, 0, 1)
  const end = localDate(9999, 11, 31)
  const picker = new CalendarSelectionController({ mode: 'range', rangeValidationBudget: 10 }, { start, end: null })
  assert.equal(picker.select(end), false)
  picker.update({ rangeValidationBudget: null })
  const later = localDate(152, 0, 1)
  assert.equal(picker.select(later), true)
  assert.throws(() => picker.update({ rangeValidationBudget: 0 }), RangeError)
  assert.throws(() => picker.update({ rangeValidationBudget: Infinity }), RangeError)
})
