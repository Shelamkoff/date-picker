import test from 'node:test'
import assert from 'node:assert/strict'
import { DatePickerController } from '../dist/core/controller.js'

function inTimeZone(timeZone, run) {
  const previous = process.env.TZ
  process.env.TZ = timeZone
  try {
    run()
  }
  finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
}

test('minute selection uses the bounded second occurrence of a repeated hour', () => {
  inTimeZone('America/New_York', () => {
    const picker = new DatePickerController({
      enableTime: true,
      minDate: new Date('2024-11-03T06:00:00Z'),
      maxDate: new Date('2024-11-03T07:00:00Z'),
    }, new Date('2024-11-03T06:00:00Z'))

    assert.ok(picker.snapshot.columns.minutes.includes(59))
    assert.equal(picker.select('minute', 59), true)
    assert.equal(picker.value.toISOString(), '2024-11-03T06:59:00.000Z')
  })
})

test('minute selection uses the bounded first occurrence of a repeated hour', () => {
  inTimeZone('America/New_York', () => {
    const picker = new DatePickerController({
      enableTime: true,
      minDate: new Date('2024-11-03T04:00:00Z'),
      maxDate: new Date('2024-11-03T05:59:00Z'),
    }, new Date('2024-11-03T05:59:00Z'))

    assert.ok(picker.snapshot.columns.minutes.includes(0))
    assert.equal(picker.select('minute', 0), true)
    assert.equal(picker.value.toISOString(), '2024-11-03T05:00:00.000Z')
  })
})

test('a day interrupted by a midnight rollback is unavailable inside its instant gap', () => {
  inTimeZone('America/St_Johns', () => {
    const minDate = new Date('1988-10-30T02:00:00Z')
    const picker = new DatePickerController({
      enableTime: true,
      minDate,
      maxDate: new Date('1988-10-30T02:30:00Z'),
    }, minDate)

    assert.deepEqual(picker.snapshot.columns.days, [29])
    assert.equal(picker.select('day', 30), false)
    assert.equal(picker.value.getTime(), minDate.getTime())
  })
})

test('a month interrupted by a midnight rollback is unavailable inside its instant gap', () => {
  inTimeZone('America/St_Johns', () => {
    const minDate = new Date('2009-11-01T02:45:00Z')
    const picker = new DatePickerController({
      enableTime: true,
      minDate,
      maxDate: new Date('2009-11-01T03:00:00Z'),
    }, minDate)

    assert.deepEqual(picker.snapshot.columns.months, [10])
    assert.equal(picker.select('month', 11), false)
    assert.equal(picker.value.getTime(), minDate.getTime())
  })
})

test('a brief next-month occurrence between repeated previous-month times can be selected', () => {
  inTimeZone('America/St_Johns', () => {
    const picker = new DatePickerController({
      enableTime: true,
      minDate: new Date('2009-11-01T02:00:00Z'),
      maxDate: new Date('2009-11-01T03:00:00Z'),
    }, new Date('2009-11-01T02:00:00Z'))

    assert.deepEqual(picker.snapshot.columns.months, [10, 11])
    assert.equal(picker.select('month', 11), true)
    assert.equal(picker.value.toISOString(), '2009-11-01T02:30:00.000Z')
    assert.deepEqual(picker.snapshot.columns.days, [1])
  })
})

test('year bounds preserve both calendar years across a New Year rollback', () => {
  inTimeZone('America/Phoenix', () => {
    const minDate = new Date('1944-01-01T06:00:00Z')
    const maxDate = new Date('1944-01-01T06:30:00Z')
    const picker = new DatePickerController({
      enableTime: true,
      minDate,
      maxDate,
      pastYears: 2,
      futureYears: 2,
    }, minDate)

    assert.deepEqual(picker.snapshot.columns.years, [1943, 1944])
    assert.equal(picker.select('year', 1943), true)
    assert.equal(picker.value.getFullYear(), 1943)
    assert.ok(picker.value >= minDate && picker.value <= maxDate)
    assert.equal(picker.select('year', 1944), true)
    assert.equal(picker.value.getTime(), minDate.getTime())
  })
})

test('one-sided instant bounds do not truncate available civil years after a rollback', () => {
  inTimeZone('America/Phoenix', () => {
    const seed = new Date('1944-01-01T06:00:00Z')
    const lower = new DatePickerController({
      enableTime: true,
      minDate: seed,
      pastYears: 2,
      futureYears: 2,
    }, seed)
    assert.ok(lower.snapshot.columns.years.includes(1943))
    assert.equal(lower.select('year', 1943), true)
    assert.equal(lower.value.getFullYear(), 1943)
    assert.ok(lower.value >= seed)

    const upper = new DatePickerController({
      enableTime: true,
      maxDate: new Date('1944-01-01T06:30:00Z'),
      pastYears: 2,
      futureYears: 2,
    }, seed)
    assert.ok(upper.snapshot.columns.years.includes(1944))
    assert.equal(upper.snapshot.parts.year, 1944)
  })
})
