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
