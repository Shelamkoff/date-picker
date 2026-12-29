import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

test('unsupported runtime configurations fail before mounting or mutating a picker', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { DatePicker, TimePicker, createPeriodPicker, createDatePickerInput, normalizeTimeValue } = await import('./dist/index.js')
      const host = document.createElement('div')
      const existing = document.createElement('span')
      host.append(existing); document.body.append(host)
      const failures = []
      const actions = [
        () => new DatePicker(host, { precision: 'week' }),
        () => createPeriodPicker(host, { view: 'week' }),
        () => createDatePickerInput(host, { view: 'unknown' }),
        () => createDatePickerInput(host, { onChange: true }),
        () => new TimePicker(host, { formatValue: true }),
        () => new TimePicker(host, { onChange: true }),
        () => new TimePicker(host, { now: true, value: '10:00' }),
        () => normalizeTimeValue('10:00', { now: true }),
      ]
      for (const action of actions) {
        try {
          action()
          failures.push('accepted')
        } catch (error) {
          failures.push(error.name)
        }
      }
      const unchanged = host.children.length === 1 && host.firstElementChild === existing
      const picker = new TimePicker(host, { value: '10:00' })
      const before = picker.element.textContent
      let rejected = false
      try {
        picker.update({ value: '11:00', onChange: true })
      } catch (error) { rejected = error instanceof TypeError }
      const atomic = rejected && picker.value === '10:00' && picker.element.textContent === before
      picker.update({ value: '11:00', onChange: null, formatValue: null, now: null })
      const recovered = picker.value
      picker.destroy(); host.remove()
      return { failures, unchanged, atomic, recovered }
    })
    assert.deepEqual(result, {
      failures: ['RangeError', 'RangeError', 'RangeError', 'TypeError', 'TypeError', 'TypeError', 'TypeError', 'TypeError'],
      unchanged: true, atomic: true, recovered: '11:00',
    })
  } finally { await page.close() }
})

test('DatePicker uses one captured value and bounds for both model and rendered wheels', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { DatePicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const date = day => new Date(2026, 5, day)
      const make = () => new DatePicker(host, { value: date(15), inline: true, formatValue: value => String(value.getDate()) })
      const state = picker => ({
        value: picker.value.getDate(),
        shown: Number(picker.element.querySelector('.sdp-datepicker__value').textContent),
        selected: Number(picker.element.querySelector('.sdp-wheel[aria-label="Day"] [aria-selected="true"]').textContent),
        minimum: picker.snapshot.options.minDate?.getDate() ?? null,
        maximum: picker.snapshot.options.maxDate?.getDate() ?? null,
        modelDays: picker.snapshot.columns.days,
        wheelDays: [...picker.element.querySelectorAll('.sdp-wheel[aria-label="Day"] [role="option"]')].map(option => Number(option.textContent)),
      })
      const picker = make()
      let valueReads = 0, minReads = 0, maxReads = 0
      picker.update({ get value() { return date(15 + ++valueReads) } })
      const value = state(picker)
      picker.setValue(date(15))
      picker.update({
        get minDate() { return date(15 + ++minReads) },
        get maxDate() { return date(25 - ++maxReads) },
      })
      const bounds = state(picker)
      picker.destroy()
      // The same ordinary object produces the same public and rendered state.
      const control = make()
      control.update({ value: date(16), minDate: date(16), maxDate: date(24) })
      const plain = state(control)
      control.destroy(); host.remove()
      return { value, bounds, plain, reads: [valueReads, minReads, maxReads] }
    })
    const boundedDays = Array.from({ length: 9 }, (_, i) => 16 + i)
    const allDays = Array.from({ length: 30 }, (_, i) => i + 1)
    assert.deepEqual(result, {
      value: { value: 16, shown: 16, selected: 16, minimum: null, maximum: null, modelDays: allDays, wheelDays: allDays },
      bounds: { value: 16, shown: 16, selected: 16, minimum: 16, maximum: 24, modelDays: boundedDays, wheelDays: boundedDays },
      plain: { value: 16, shown: 16, selected: 16, minimum: 16, maximum: 24, modelDays: boundedDays, wheelDays: boundedDays },
      reads: [1, 1, 1],
    })
  } finally { await page.close() }
})

test('DatePicker snapshots structural formatters, callbacks and dates without replaying accessors', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { DatePicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const date = day => new Date(2026, 5, day)
      const reads = { constructor: 0, formatter: 0, month: 0, handler: 0, minimum: 0, maximum: 0 }
      const changes = []
      const picker = new DatePicker(host, {
        value: date(17), inline: true,
        get formatValue() {
          const index = ++reads.constructor
          return value => `initial${index}:${value.getDate()}`
        },
      })
      const initial = picker.element.querySelector('.sdp-datepicker__value').textContent
      const min = date(16), requested = date(18)
      const patch = {
        get minDate() { reads.minimum++; return min },
        get maxDate() { reads.maximum++; min.setDate(25); return date(24) },
        value: requested,
        get formatValue() {
          reads.formatter++; delete this.formatValue; requested.setDate(30)
          return value => `updated:${value.getDate()}`
        },
        get formatMonth() {
          reads.month++; delete this.formatMonth
          return month => `M${month}`
        },
        get onChange() {
          reads.handler++; delete this.onChange
          return (value, reason) => changes.push([value, reason])
        },
      }
      let error = null
      try { picker.update(patch) } catch (failure) { error = failure.name }
      const after = {
        value: picker.value?.getDate(), shown: picker.element.querySelector('.sdp-datepicker__value').textContent,
        minimum: picker.snapshot.options.minDate?.getDate(), maximum: picker.snapshot.options.maxDate?.getDate(),
        month: picker.element.querySelector('.sdp-wheel[aria-label="Month"] [aria-selected="true"]').textContent,
      }
      picker.clear(); picker.destroy(); host.remove()
      return { reads, initial, after, changes, error }
    })
    assert.deepEqual(result, {
      reads: { constructor: 1, formatter: 1, month: 1, handler: 1, minimum: 1, maximum: 1 },
      initial: 'initial1:17',
      after: { value: 18, shown: 'updated:18', minimum: 16, maximum: 24, month: 'M6' },
      changes: [[null, 'clear']], error: null,
    })
  } finally { await page.close() }
})

test('a newer DatePicker update from an option getter supersedes the older patch', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { DatePicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const date = day => new Date(2026, 5, day)
      const picker = new DatePicker(host, { value: date(15), inline: true, formatValue: value => String(value.getDate()) })
      let reads = 0
      picker.update({
        get value() {
          if (++reads === 1) picker.update({ value: date(21), minDate: date(20) })
          return date(16)
        },
        minDate: date(16),
      })
      const result = {
        reads, value: picker.value.getDate(), shown: Number(picker.element.querySelector('.sdp-datepicker__value').textContent),
        selected: Number(picker.element.querySelector('.sdp-wheel[aria-label="Day"] [aria-selected="true"]').textContent),
        minimum: picker.snapshot.options.minDate.getDate(),
      }
      picker.destroy(); host.remove()
      return result
    })
    assert.deepEqual(result, { reads: 1, value: 21, shown: 21, selected: 21, minimum: 20 })
  } finally { await page.close() }
})

test('TimePicker updates use the same callbacks they validated, reading each getter once', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { TimePicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const picker = new TimePicker(host, { value: '10:00' })
      const changes = []
      let formats = 0, handlers = 0
      picker.update({
        get formatValue() {
          if (++formats > 1) throw new Error('formatValue read twice')
          return value => `Time ${value}`
        },
        get onChange() {
          if (++handlers > 1) throw new Error('onChange read twice')
          return value => changes.push(value)
        },
      })
      const formatted = picker.element.textContent.includes('Time 10:00')
      picker.clear()
      picker.destroy()
      return { formats, handlers, changes, formatted }
    })
    assert.deepEqual(result, { formats: 1, handlers: 1, changes: [null], formatted: true })
  } finally { await page.close() }
})

test('time bounds and keyboard navigation work without ES2022 object and array helpers', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { TimePicker, dayInterval } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      delete Object.hasOwn
      delete Array.prototype.at
      const picker = new TimePicker(host, { value: '10:15', inline: true, minuteStep: 15 })
      picker.update({ minTime: '10:15', maxTime: '10:45', value: '11:00' })
      const values = [picker.value]
      const minutes = host.querySelector('.sdp-wheel[aria-label="Minutes"]')
      for (const key of ['Home', 'End']) {
        minutes.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
        values.push(picker.value)
      }
      picker.destroy()
      return { values, end: dayInterval(2026, 1, 1, true)[1].toISOString() }
    })
    assert.deepEqual(result, { values: ['10:45', '10:15', '10:45'], end: '2026-01-01T23:59:00.000Z' })
  } finally { await page.close() }
})

test('TimePicker applies a callback supplied by a self-removing getter', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const changes = await page.evaluate(async () => {
      const { TimePicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const changes = []
      const picker = new TimePicker(host, { value: '10:00', onChange: () => changes.push('old') })
      picker.update({
        get onChange() {
          delete this.onChange
          return value => changes.push(value)
        },
      })
      picker.clear()
      picker.destroy()
      return changes
    })
    assert.deepEqual(changes, [null])
  } finally { await page.close() }
})

test('TimePicker uses structural options for construction and updates just like plain fields', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { TimePicker } = await import('./dist/index.js')
      const rows = []
      for (const kind of ['construct', 'update']) {
        for (const shape of ['plain', 'structural']) {
          const reads = {}
          const changes = []
          const settings = { value: '10:15', minTime: '10:30', maxTime: '11:00', minuteStep: 30,
            inline: true, pickerLabel: 'Working time',
            formatValue(value) { 'use strict'; if (this !== undefined) throw new Error('unexpected formatter receiver'); return 'Custom ' + value },
            onChange(value, reason) { 'use strict'; if (this !== undefined) throw new Error('unexpected callback receiver'); changes.push([value, reason]) } }
          const prototype = {}
          const config = shape === 'plain' ? settings : Object.create(prototype)
          for (const [key, value] of Object.entries(settings)) {
            Object.defineProperty(prototype, key, {
              get() {
                if (this !== config) throw new Error('unexpected getter receiver')
                reads[key] = (reads[key] ?? 0) + 1
                return value
              },
            })
          }
          const host = document.body.appendChild(document.createElement('div'))
          const picker = kind === 'construct' ? new TimePicker(host, config) : new TimePicker(host, { value: '09:00', inline: true })
          try {
            if (kind === 'update') picker.update(config)
            const read = () => ({
              value: picker.value,
              shown: picker.element.querySelector('.sdp-datepicker__value').textContent,
              inline: picker.isOpen,
              minutes: [...picker.element.querySelectorAll('[aria-label="Minutes"] [role="option"]')].map(option => Number(option.textContent)),
            })
            const initial = read()
            picker.setValue('11:30')
            const bounded = read()
            picker.clear()
            rows.push({ kind, shape, reads, initial, bounded, changes })
          } finally { picker.destroy(); host.remove() }
        }
      }
      return rows
    })
    for (const row of result) {
      assert.deepEqual(row.initial, { value: '10:30', shown: 'Custom 10:30', inline: true, minutes: [30] }, row.kind + '/' + row.shape)
      assert.deepEqual(row.bounded, { value: '11:00', shown: 'Custom 11:00', inline: true, minutes: [0] }, row.kind + '/' + row.shape)
      assert.deepEqual(row.changes, [[null, 'clear']])
      assert.deepEqual(row.reads, row.shape === 'plain' ? {} : {
        value: 1, minTime: 1, maxTime: 1, minuteStep: 1, inline: 1, pickerLabel: 1, formatValue: 1, onChange: 1,
      })
    }
  } finally { await page.close() }
})


test('TimePicker captures option getters inside the owning wheel mutation', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { TimePicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const picker = new TimePicker(host, { value: '10:00', inline: true })
      const changes = []
      let reads = 0
      const patch = {
        get value() {
          reads++
          picker.update({ value: '11:30', minTime: '11:30', maxTime: '12:00', minuteStep: 30,
            formatValue: value => 'New ' + value, onChange: (value, reason) => changes.push([value, reason]) })
          return '10:30'
        },
        minTime: '10:30', maxTime: '11:00', minuteStep: 15,
        formatValue: value => 'Old ' + value,
        onChange: () => changes.push('old'),
      }
      const state = () => ({
        value: picker.value, shown: picker.element.querySelector('.sdp-datepicker__value').textContent,
        minutes: [...picker.element.querySelectorAll('[aria-label="Minutes"] [role="option"]')].map(option => Number(option.textContent)),
      })
      try {
        picker.update(patch)
        const latest = state()
        picker.update({})
        const inherited = state()
        picker.setValue('10:45')
        const bounded = state()
        picker.clear()
        // Explicit undefined clears these adapter-owned constraints and callbacks;
        // absent options above must continue to preserve them.
        picker.update(Object.create({
          minTime: undefined, maxTime: undefined, minuteStep: undefined,
          formatValue: undefined, onChange: undefined,
        }))
        picker.setValue('10:45')
        const released = state()
        picker.clear()
        return { reads, latest, inherited, bounded, released, changes }
      } finally { picker.destroy(); host.remove() }
    })
    const constrained = { value: '11:30', shown: 'New 11:30', minutes: [30] }
    assert.deepEqual(result, {
      reads: 1, latest: constrained, inherited: constrained, bounded: constrained,
      released: { value: '10:45', shown: '10:45', minutes: Array.from({ length: 60 }, (_, i) => i) },
      changes: [[null, 'clear']],
    })
  } finally { await page.close() }
})


test('TimePicker option capture preserves nested mutations, failed validation and destruction', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { TimePicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const picker = new TimePicker(host, { value: '10:00', inline: true, minuteStep: 15 })
      const state = () => ({
        value: picker.value,
        minutes: [...picker.element.querySelectorAll('[aria-label="Minutes"] [role="option"]')].map(option => Number(option.textContent)),
      })
      let rejected = false
      picker.update({
        value: '10:30',
        get minuteStep() {
          try { picker.update({ minTime: 'invalid' }) } catch (error) { rejected = error instanceof RangeError }
          return 30
        },
      })
      const afterFailure = state()
      picker.update({
        get value() { picker.setValue('11:30'); return '10:30' },
        minTime: '10:00', maxTime: '10:30',
      })
      const afterReplacement = state()
      let destroyError = null
      try {
        picker.update({ get value() { picker.destroy(); return '10:00' } })
      } catch (error) { destroyError = error.message }
      const children = host.children.length
      picker.destroy(); host.remove()
      return { rejected, afterFailure, afterReplacement, destroyError, children }
    })
    assert.deepEqual(result, {
      rejected: true,
      afterFailure: { value: '10:30', minutes: [0, 30] },
      afterReplacement: { value: '11:30', minutes: [0, 30] },
      destroyError: null, children: 0,
    })
  } finally { await page.close() }
})

test('CalendarDatePicker accepts structural inherited calendar options in every selection mode', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const date = day => new Date(2026, 6, day)
      const valueDays = value => value instanceof Date ? [value.getDate()]
        : Array.isArray(value) ? value.map(day => day.getDate())
        : value?.start ? [value.start.getDate(), ...(value.end ? [value.end.getDate()] : [])] : []
      const results = []
      for (const mode of ['single', 'range', 'multiple']) {
        const value = mode === 'single' ? date(15) : mode === 'range' ? { start: date(15), end: date(17) } : [date(15), date(17)]
        const reads = {}
        let receiverOK = true
        const prototype = {}
        const options = Object.create(prototype)
        for (const [key, setting] of Object.entries({ mode, value, minDate: date(5), maxDate: date(19), inline: true,
          weekStartsOn: 0, formatValue: selected => valueDays(selected).join(':') })) {
          Object.defineProperty(prototype, key, {
            get() { receiverOK &&= this === options; reads[key] = (reads[key] ?? 0) + 1; return setting },
          })
        }
        const read = picker => ({
          mode: picker.mode, value: valueDays(picker.value), weekStartsOn: picker.snapshot.weekStartsOn,
          shown: picker.element.querySelector('.sdp-datepicker__value').textContent,
          allowed: [4, 5, 19, 20].map(day => !picker.element.querySelector(
            `[data-day-ordinal="${civilDayNumber(2026, 7, day)}"]`).disabled),
        })
        let picker, control
        try {
          picker = new CalendarDatePicker(host, options)
          control = new CalendarDatePicker(host, { mode, value, minDate: date(5), maxDate: date(19), inline: true,
            weekStartsOn: 0, formatValue: selected => valueDays(selected).join(':') })
          const initial = read(picker), plain = read(control)
          const changes = []
          const patch = Object.create({
            get minDate() { receiverOK &&= this === patch; reads.patchMin = (reads.patchMin ?? 0) + 1; return date(4) },
            get maxDate() { receiverOK &&= this === patch; reads.patchMax = (reads.patchMax ?? 0) + 1; return date(20) },
            get onChange() { receiverOK &&= this === patch; reads.handler = (reads.handler ?? 0) + 1; return (value, reason) => changes.push([valueDays(value), reason]) },
          })
          picker.update(patch)
          const updated = read(picker)
          picker.clear()
          results.push({ mode, initial, plain, updated, reads, changes, receiverOK, error: null })
        } catch (error) {
          results.push({ mode, error: error.message, reads, receiverOK })
        } finally { picker?.destroy(); control?.destroy() }
      }
      host.remove()
      return results
    })
    for (const row of result) {
      const value = row.mode === 'single' ? [15] : [15, 17]
      const expected = { mode: row.mode, value, weekStartsOn: 0, shown: value.join(':'), allowed: [false, true, true, false] }
      assert.deepEqual(row, {
        mode: row.mode, initial: expected, plain: expected, updated: { ...expected, allowed: [true, true, true, true] },
        reads: { mode: 1, value: 1, minDate: 1, maxDate: 1, inline: 1, weekStartsOn: 1, formatValue: 1,
          patchMin: 1, patchMax: 1, handler: 1 }, changes: [[[], 'clear']], receiverOK: true, error: null,
      })
    }
  } finally { await page.close() }
})

test('CalendarDatePicker uses one captured value and one-shot callbacks for model, selection and trigger', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const date = day => new Date(2026, 6, day)
      const changes = [], events = []
      host.addEventListener('date-picker-change', event => events.push(event.detail.reason))
      const reads = { constructor: 0, value: 0, format: 0, handler: 0 }
      const picker = new CalendarDatePicker(host, { inline: true,
        get value() { return date(14 + ++reads.constructor) } })
      const state = () => ({
        value: picker.value?.getDate() ?? null,
        shown: picker.element.querySelector('.sdp-datepicker__value').textContent,
        selected: picker.snapshot.days.filter(day => day.selected).map(day => day.day),
        dom: [...picker.element.querySelectorAll('.sdp-calendar__day.is-selected:not(.is-outside)')].map(day => Number(day.textContent)),
        day4Disabled: picker.element.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 7, 4)}"]`).disabled,
      })
      const initial = state()
      picker.update({ get value() { return date(15 + ++reads.value) }, minDate: date(5) })
      const changed = state()
      let error = null
      try {
        picker.update({
          get formatValue() { reads.format++; delete this.formatValue; return value => value ? 'day:' + value.getDate() : 'empty' },
          get onChange() { reads.handler++; delete this.onChange; return (value, reason) => changes.push([value?.getDate() ?? null, reason]) },
        })
      } catch (failure) { error = failure.name }
      const formatted = state()
      picker.update({ value: undefined, minDate: undefined, formatValue: undefined, onChange: undefined })
      const inherited = state()
      const silent = [changes.length, events.length]
      picker.clear()
      const cleared = { value: picker.value, shown: picker.element.querySelector('.sdp-datepicker__value').textContent }
      picker.update({ value: date(15), minDate: null, formatValue: null, onChange: null })
      const reset = state()
      picker.clear()
      picker.destroy(); host.remove()
      return { initial, changed, formatted, inherited, reset, cleared, reads, silent, changes, events, error }
    })
    const plain = { value: 15, shown: '07/15/2026', selected: [15], dom: [15], day4Disabled: false }
    const changed = { value: 16, shown: '07/16/2026', selected: [16], dom: [16], day4Disabled: true }
    const formatted = { ...changed, shown: 'day:16' }
    assert.deepEqual(result, { initial: plain, changed, formatted, inherited: formatted, reset: plain,
      cleared: { value: null, shown: 'empty' }, reads: { constructor: 1, value: 1, format: 1, handler: 1 },
      silent: [0, 0], changes: [[null, 'clear']], events: ['clear', 'clear'], error: null })
  } finally { await page.close() }
})

test('CalendarDatePicker captures Date, range and multiple values before later getters can mutate them', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const date = day => new Date(2026, 6, day)
      const valueDays = value => value instanceof Date ? [value.getDate()]
        : Array.isArray(value) ? value.map(day => day.getDate()) : [value.start.getDate(), value.end.getDate()]
      const results = []
      for (const mode of ['single', 'range', 'multiple']) for (const phase of ['construct', 'update']) {
        const start = date(15), end = date(17), min = date(5)
        const value = mode === 'single' ? start : mode === 'range' ? { start, end } : [start, end]
        const reads = { value: 0, minimum: 0, maximum: 0 }
        const patch = { mode, inline: true,
          get value() { reads.value++; return value },
          get minDate() { reads.minimum++; return min },
          get maxDate() {
            reads.maximum++; start.setDate(18); end.setDate(19); min.setDate(13)
            if (Array.isArray(value)) value.push(date(20))
            return date(25)
          },
        }
        let picker
        try {
          if (phase === 'construct') picker = new CalendarDatePicker(host, patch)
          else {
            const initial = mode === 'single' ? date(9) : mode === 'range' ? { start: date(9), end: date(10) } : [date(9)]
            picker = new CalendarDatePicker(host, { mode, inline: true, value: initial })
            picker.update(patch)
          }
          results.push({ mode, phase, value: valueDays(picker.value), reads,
            day4Disabled: picker.element.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 7, 4)}"]`).disabled,
            day5Disabled: picker.element.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 7, 5)}"]`).disabled,
          })
        } finally { picker?.destroy() }
      }
      const start = date(15), counts = { start: 0, end: 0 }, range = Object.create({
        get start() { counts.start++; return start },
        get end() { counts.end++; start.setDate(18); return date(17) },
      })
      const picker = new CalendarDatePicker(host, { mode: 'range', inline: true, value: range })
      const endpoints = { value: valueDays(picker.value), counts }
      picker.destroy(); host.remove()
      return { results, endpoints }
    })
    assert.equal(result.results.length, 6)
    for (const row of result.results) assert.deepEqual(row, { mode: row.mode, phase: row.phase,
      value: row.mode === 'single' ? [15] : [15, 17], reads: { value: 1, minimum: 1, maximum: 1 },
      day4Disabled: true, day5Disabled: false })
    assert.deepEqual(result.endpoints, { value: [15, 17], counts: { start: 1, end: 1 } })
  } finally { await page.close() }
})

test('newer public CalendarDatePicker mutations from a structural option getter own model and DOM', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const date = day => new Date(2026, 6, day)
      const results = []
      for (const action of ['update', 'setValue', 'destroy', 'failedUpdate']) for (const formatted of [false, true]) {
        const events = []
        const onChange = (_value, reason) => events.push(reason)
        const picker = new CalendarDatePicker(host, { value: date(15), inline: true, onChange,
          ...(formatted ? { formatValue: value => value ? 'day:' + value.getDate() : '' } : {}) })
        let reads = 0, nestedError = null, outerError = null
        try {
          picker.update({ get value() {
            if (++reads === 1) {
              if (action === 'update') picker.update({ value: date(21), minDate: date(20) })
              if (action === 'setValue') picker.setValue(date(21))
              if (action === 'destroy') picker.destroy()
              if (action === 'failedUpdate') {
                try { picker.update({ value: date(21), maxDate: date(19) }) }
                catch (error) { nestedError = error.name }
              }
            }
            return date(16)
          }, minDate: date(16) })
        } catch (error) { outerError = error.name }
        const state = () => ({
          value: picker.value.getDate(),
          shown: picker.element.querySelector('.sdp-datepicker__value').textContent,
          model: picker.snapshot.days.filter(day => day.selected).map(day => day.day),
          dom: [...picker.element.querySelectorAll('.sdp-calendar__day.is-selected:not(.is-outside)')].map(day => Number(day.textContent)),
          day16Disabled: picker.element.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 7, 16)}"]`).disabled,
          modelDay16Disabled: picker.snapshot.days.find(day => !day.outside && day.day === 16).disabled,
        })
        const current = action === 'destroy' ? null : state()
        const mounted = picker.element.isConnected
        if (action !== 'destroy') picker.update({})
        const next = action === 'destroy' ? null : state()
        results.push({ action, formatted, reads, nestedError, outerError, current, next, mounted, events })
        picker.destroy()
      }
      host.remove()
      return results
    })
    assert.equal(result.length, 8)
    for (const row of result) {
      const day = row.action === 'failedUpdate' ? 16 : 21
      const expected = row.action === 'destroy' ? null : { value: day, shown: row.formatted ? 'day:' + day : '07/' + day + '/2026',
        model: [day], dom: [day], day16Disabled: row.action === 'update', modelDay16Disabled: row.action === 'update' }
      assert.deepEqual(row, { action: row.action, formatted: row.formatted, reads: 1,
        nestedError: row.action === 'failedUpdate' ? 'RangeError' : null, outerError: null,
        current: expected, next: expected, mounted: row.action !== 'destroy', events: [] })
    }
  } finally { await page.close() }
})
