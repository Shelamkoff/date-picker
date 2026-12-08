import test from 'node:test'
import assert from 'node:assert/strict'
import { DatePickerController, dateToParts } from '../dist/core/index.js'

test('wheel snapshots and columns are recomputed when the default timezone changes', () => {
  const previous = process.env.TZ
  try {
    process.env.TZ = 'UTC'
    const instant = new Date('2024-03-10T07:30:00Z')
    const picker = new DatePickerController({ enableTime: true }, instant)
    assert.equal(picker.snapshot.parts.hour, 7)
    assert.ok(picker.snapshot.columns.hours.includes(2))
    process.env.TZ = 'America/New_York'
    const snapshot = picker.snapshot
    assert.deepEqual(snapshot.parts, dateToParts(snapshot.draft))
    assert.equal(snapshot.parts.hour, 3)
    assert.equal(snapshot.value?.getTime(), instant.getTime())
    assert.ok(!snapshot.columns.hours.includes(2))
    process.env.TZ = 'UTC'
    assert.equal(picker.snapshot.parts.hour, 7)
    assert.ok(picker.snapshot.columns.hours.includes(2))
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})

test('date-only wheel re-normalizes bounds and its value in the new default timezone', () => {
  const previous = process.env.TZ
  try {
    process.env.TZ = 'UTC'
    const instant = new Date('2026-01-03T00:00:00Z')
    const picker = new DatePickerController({ minDate: instant, maxDate: instant }, instant)
    assert.equal(picker.snapshot.parts.day, 3)
    process.env.TZ = 'America/New_York'
    const snapshot = picker.snapshot
    assert.equal(snapshot.parts.day, 2)
    assert.equal(snapshot.value?.getHours(), 0)
    assert.deepEqual(snapshot.columns.days, [2])
    assert.equal(picker.isOutOfRange, false)
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})


test('distinct explicit POSIX zones invalidate caches even when Intl cannot name them', () => {
  const previous = process.env.TZ
  try {
    process.env.TZ = 'UTC+3'
    const instant = new Date('2024-01-15T12:30:00Z')
    const picker = new DatePickerController({ enableTime: true }, instant)
    assert.equal(picker.snapshot.parts.hour, 9)
    process.env.TZ = 'UTC-9'
    assert.equal(picker.snapshot.parts.hour, 21)
    assert.deepEqual(picker.snapshot.parts, dateToParts(instant))
    assert.equal(picker.value?.getTime(), instant.getTime())
    process.env.TZ = 'UTC+3'
    assert.equal(picker.snapshot.parts.hour, 9)
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})
