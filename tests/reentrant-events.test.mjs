import test from 'node:test'
import assert from 'node:assert/strict'
import { CalendarSelectionController, DatePickerController, localDate } from '../dist/core/index.js'

test('wheel subscribers receive nested changes in emission order with their own snapshots', () => {
  const picker = new DatePickerController({}, localDate(2026, 0, 1))
  const seen = []
  picker.subscribe(event => {
    if (event.type === 'change' && event.value?.getDate() === 2) picker.select('day', 3)
  })
  picker.subscribe((event, snapshot) => {
    if (event.type === 'change') seen.push([event.value?.getDate(), snapshot.value?.getDate()])
  })
  picker.select('day', 2)
  assert.deepEqual(seen, [[2, 2], [3, 3]])
  assert.equal(picker.value?.getDate(), 3)
})

test('calendar subscribers receive nested changes in emission order', () => {
  const picker = new CalendarSelectionController({}, localDate(2026, 0, 1))
  const seen = []
  picker.subscribe(event => {
    if (event.type === 'change' && event.value?.getDate() === 2) {
      event.value.setDate(10)
      picker.select(localDate(2026, 0, 3))
    }
  })
  picker.subscribe(event => {
    if (event.type === 'change') seen.push(event.value?.getDate())
  })
  picker.select(localDate(2026, 0, 2))
  assert.deepEqual(seen, [2, 3])
  assert.equal(picker.value?.getDate(), 3)
})

test('a throwing subscriber does not leave queued stale events', () => {
  const picker = new CalendarSelectionController({}, localDate(2026, 0, 1))
  const seen = []
  const stop = picker.subscribe(event => {
    if (event.type === 'change') {
      picker.select(localDate(2026, 0, 3))
      throw new Error('listener failure')
    }
  })
  assert.throws(() => picker.select(localDate(2026, 0, 2)), /listener failure/)
  stop()
  picker.subscribe(event => { if (event.type === 'change') seen.push(event.value?.getDate()) })
  picker.select(localDate(2026, 0, 4))
  assert.deepEqual(seen, [4])
})


test('wheel controller delivers a long nested change chain with consistent snapshots', () => {
  const picker = new DatePickerController({ pastYears: 1, futureYears: 1 }, localDate(2026, 0, 1))
  const count = 5000
  let triggered = 0, delivered = 0
  picker.subscribe(event => {
    if (event.type !== 'change') return
    triggered++
    if (triggered < count) picker.select('day', event.value.getDate() === 1 ? 2 : 1)
  })
  picker.subscribe((event, snapshot) => {
    if (event.type !== 'change') return
    delivered++
    assert.equal(event.value.getDate(), delivered % 2 === 1 ? 2 : 1)
    assert.equal(snapshot.value.getTime(), event.value.getTime())
  })
  picker.select('day', 2)
  assert.equal(delivered, count)
  assert.equal(triggered, count)
  assert.equal(picker.value.getDate(), 1)
})

test('stale unsubscribe handles cannot remove a new subscription for the same callback', () => {
  for (const Controller of [DatePickerController, CalendarSelectionController]) {
    const picker = new Controller({}, localDate(2026, 0, 1))
    const seen = []
    const listener = event => seen.push(event.type)
    const stop = picker.subscribe(listener)
    const duplicate = picker.subscribe(listener)
    stop()
    const current = picker.subscribe(listener)
    stop()
    duplicate()
    picker.setValue(localDate(2026, 0, 2))
    assert.equal(seen.length, 1, Controller.name)
    current()
    picker.setValue(localDate(2026, 0, 3))
    assert.equal(seen.length, 1, Controller.name)
  }
})

test('a new registration does not receive changes already queued for a prior registration', () => {
  for (const Controller of [DatePickerController, CalendarSelectionController]) {
    const picker = new Controller({}, localDate(2026, 0, 1))
    const seen = []
    const listener = event => seen.push(event.type)
    let nested = false
    const stop = picker.subscribe(listener)
    picker.subscribe(() => {
      if (nested) return
      nested = true
      picker.setValue(localDate(2026, 0, 3))
      stop()
      picker.subscribe(listener)
      picker.setValue(localDate(2026, 0, 4))
    })
    picker.setValue(localDate(2026, 0, 2))
    assert.deepEqual(seen, ['state', 'state'], Controller.name)
  }
})
