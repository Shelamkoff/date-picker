import test from 'node:test'
import assert from 'node:assert/strict'
import { DatePickerController } from '../dist/core/controller.js'

function coldSnapshotCost(minuteStep) {
  const NativeDate = globalThis.Date
  const picker = new DatePickerController({
    enableTime: true,
    minuteStep,
    pastYears: 0,
    futureYears: 0,
  }, new NativeDate(2026, 0, 15, 12, 30))
  let constructions = 0
  class CountingDate extends NativeDate {
    constructor(...args) {
      super(...args)
      constructions += 1
    }
  }
  globalThis.Date = CountingDate
  try {
    const snapshot = picker.snapshot
    return { constructions, hours: snapshot.columns.hours }
  }
  finally {
    globalThis.Date = NativeDate
  }
}

test('hour discovery stops once an available minute is found', () => {
  const sparse = coldSnapshotCost(30)
  const dense = coldSnapshotCost(1)

  assert.deepEqual(dense.hours, Array.from({ length: 24 }, (_, hour) => hour))
  assert.deepEqual(dense.hours, sparse.hours)
  // A denser selected-minute column needs more work, but merely discovering
  // an available hour must not enumerate all sixty minutes of every hour.
  assert.ok(
    dense.constructions <= sparse.constructions * 2,
    `dense hours constructed ${dense.constructions} dates vs ${sparse.constructions} for sparse hours`,
  )
})

test('an hour remains selectable when only exact off-grid bound minutes are available', () => {
  const minDate = new Date(2026, 0, 15, 10, 7)
  const maxDate = new Date(2026, 0, 15, 10, 8)
  const picker = new DatePickerController({
    enableTime: true,
    minuteStep: 30,
    minDate,
    maxDate,
  }, minDate)

  assert.deepEqual(picker.snapshot.columns.hours, [10])
  assert.deepEqual(picker.snapshot.columns.minutes, [7, 8])
  assert.equal(picker.select('minute', 8), true)
  assert.equal(picker.value.getTime(), maxDate.getTime())
})
