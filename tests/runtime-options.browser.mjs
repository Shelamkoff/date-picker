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
