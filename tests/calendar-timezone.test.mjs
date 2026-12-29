import test from 'node:test'
import assert from 'node:assert/strict'
import { CalendarSelectionController } from '@shelamkoff/date-picker/core'

function fromUtcTo(zone, run) {
  const previous = process.env.TZ
  try {
    process.env.TZ = 'UTC'
    run(() => { process.env.TZ = zone })
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
}

test('existing selection agrees with the current-zone grid without a change event', () => {
  fromUtcTo('America/New_York', changeZone => {
    const picker = new CalendarSelectionController({}, new Date('2026-10-15T12:00Z'))
    const events = []
    picker.subscribe(event => events.push(event))
    changeZone()
    const expected = '2026-10-14T04:00:00.000Z'
    assert.equal(picker.value.toISOString(), expected)
    assert.equal(picker.getMonth().days.find(cell => cell.selected).date.toISOString(), expected)
    const sameDay = new Date(2026, 9, 14, 12)
    picker.setValue(sameDay)
    assert.equal(picker.select(sameDay), false)
    assert.equal(picker.value.toISOString(), expected)
    assert.deepEqual(events, [])
  })
})

test('finishing a pending range after a zone change emits two normalized endpoints', () => {
  fromUtcTo('America/New_York', changeZone => {
    const picker = new CalendarSelectionController({ mode: 'range' })
    picker.select(new Date('2026-10-15T12:00Z'))
    const events = []
    picker.subscribe(event => events.push(event))
    changeZone()
    assert.equal(picker.select(new Date(2026, 9, 16, 12)), true)
    const expected = { start: new Date('2026-10-14T04:00Z'), end: new Date('2026-10-16T04:00Z') }
    assert.deepEqual(events, [{ type: 'change', reason: 'select', value: expected }])
    assert.deepEqual(picker.value, expected)
  })
})

test('multiple selection deduplicates dates which coincide in a new zone without calling user code', () => {
  fromUtcTo('Atlantic/Azores', changeZone => {
    let calls = 0
    const picker = new CalendarSelectionController({
      mode: 'multiple', disabledDate: () => { calls++; return false },
    }, [new Date('2026-10-25T12:00Z'), new Date('2026-10-26T12:00Z')])
    changeZone()
    const before = calls
    assert.deepEqual(picker.value, [new Date('2026-10-25T00:00Z')])
    assert.equal(calls, before)
  })
})

test('normalization uses the first representable minute when midnight was skipped', () => {
  fromUtcTo('America/Sao_Paulo', changeZone => {
    const picker = new CalendarSelectionController({}, new Date('2018-11-05T12:00Z'))
    changeZone()
    assert.equal(picker.value.toISOString(), '2018-11-04T03:00:00.000Z')
    assert.equal(picker.value.getHours(), 1)
  })
})

test('zone change observes inclusive civil bounds; updating bounds validates against the new options', () => {
  fromUtcTo('America/New_York', changeZone => {
    const minDate = new Date('2026-10-15T12:00Z')
    const constrained = new CalendarSelectionController({ minDate }, minDate)
    const relaxed = new CalendarSelectionController({ minDate }, minDate)
    changeZone()
    assert.equal(constrained.value, null)
    relaxed.update({ minDate: null })
    assert.deepEqual(relaxed.value, new Date('2026-10-14T04:00Z'))
  })
})
