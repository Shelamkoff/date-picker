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
