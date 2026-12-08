import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { DatePickerController } from '../dist/core/index.js'
import { currentTimeZoneState } from '../dist/core/time-zone.js'

test('explicit Node TZ avoids repeated Intl construction and refreshes on synchronous changes', () => {
  const previous = process.env.TZ
  const Native = Intl.DateTimeFormat
  let constructions = 0
  Intl.DateTimeFormat = new Proxy(Native, {
    construct(target, args, receiver) {
      constructions++
      return Reflect.construct(target, args, receiver)
    },
  })
  try {
    process.env.TZ = 'UTC'
    const picker = new DatePickerController({ enableTime: true, pastYears: 2, futureYears: 2 }, new Date('2024-03-10T07:30:00Z'))
    assert.equal(picker.snapshot.parts.hour, 7)
    const start = constructions
    const began = performance.now()
    for (let i = 0; i < 10_000; i++) {
      assert.equal(picker.value?.getTime(), 1710055800000)
      assert.equal(picker.snapshot.parts.hour, 7)
    }
    const elapsed = performance.now() - began
    assert.equal(constructions - start, 0)
    process.env.TZ = 'America/New_York'
    const after = picker.snapshot
    assert.equal(after.parts.hour, 3)
    assert.ok(!after.columns.hours.includes(2))
    assert.equal(constructions - start, 1)
    process.env.TZ = 'UTC'
    assert.equal(picker.snapshot.parts.hour, 7)
    assert.equal(constructions - start, 2)
    delete process.env.TZ
    const beforeUnset = constructions
    assert.equal(currentTimeZoneState().zone, new Native().resolvedOptions().timeZone)
    assert.equal(currentTimeZoneState().zone, new Native().resolvedOptions().timeZone)
    assert.equal(constructions - beforeUnset, 2)
    console.log('10,000 value + snapshot reads with explicit TZ:', elapsed.toFixed(2), 'ms')
  } finally {
    Intl.DateTimeFormat = Native
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
    currentTimeZoneState()
  }
})
