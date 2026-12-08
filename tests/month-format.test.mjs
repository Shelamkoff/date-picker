import test from 'node:test'
import assert from 'node:assert/strict'
import { createMonthFormatter, formatDatePickerValue } from '../dist/core/index.js'

test('month formatter supports textual and numeric displays', () => {
  assert.equal(createMonthFormatter('en-US', 'long')(1), 'January')
  assert.equal(createMonthFormatter('en-US', 'short')(1), 'Jan')
  assert.equal(createMonthFormatter('en-US', 'narrow')(1), 'J')
  assert.equal(createMonthFormatter('en-US', 'numeric')(1), '1')
  assert.equal(createMonthFormatter('en-US', '2-digit')(1), '01')
})

test('month formatter keeps locale-specific labels', () => {
  assert.equal(createMonthFormatter('ru-RU', 'long')(1), 'Январь')
  assert.equal(createMonthFormatter('ru-RU', '2-digit')(12), '12')
})

test('cached date labels follow changes to the host time zone', () => {
  const prior = process.env.TZ
  const date = new Date('2024-01-01T01:00:00Z')
  try {
    process.env.TZ = 'UTC'
    assert.equal(formatDatePickerValue(date, true), '01/01/2024, 01:00')
    process.env.TZ = 'America/New_York'
    assert.equal(formatDatePickerValue(date, true), '12/31/2023, 20:00')
    assert.equal(formatDatePickerValue(date, false), '12/31/2023')
    assert.equal(createMonthFormatter('en-US', 'long')(1), 'January')
    process.env.TZ = 'UTC'
    assert.equal(formatDatePickerValue(date, true), '01/01/2024, 01:00')
  } finally {
    if (prior === undefined) delete process.env.TZ
    else process.env.TZ = prior
  }
})
