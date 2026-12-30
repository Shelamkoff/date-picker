import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('editable picker honors options supplied by an ordinary settings class', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1000, height: 800 } })
    const fixture = new URL('editable-options.html', url).href
    await page.route(fixture, route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount"></div>'
    }))
    await page.goto(fixture)
    for (const view of ['wheel', 'calendar', 'time', 'period']) for (const structural of [true, false]) await t.test(view + ':' + structural, async () => {
      const expected = await page.evaluate(async ({ view, structural }) => {
        const { createDatePickerInput, localDate, formatDateText } = await import('./dist/index.js')
        window.field?.destroy()
        window.changes = []
        const options = {
          wheel: { enableTime: true, minuteStep: 15 },
          calendar: { mode: 'multiple', maxSelections: 1 },
          time: { minuteStep: 15 },
          period: { precision: 'month', min: '2026-07', max: '2026-09' }
        }[view]
        options.locale = 'en-US'
        const reads = Object.fromEntries(Object.keys(options).map(key => [key, 0]))
        let optionReads = 0
        const initial = {
          wheel: localDate(2026, 6, 12, 9, 30),
          calendar: [localDate(2026, 6, 12)],
          time: '09:30',
          period: '2026-07'
        }[view]
        const text = { wheel: '2026-07-12T09:30', calendar: '2026-07-12', time: '09:30', period: '2026-07' }[view]
        const invalid = { wheel: '2026-07-12T09:31', calendar: '2026-07-13, 2026-07-14', time: '09:31', period: '2026-06' }[view]
        const valid = { wheel: '2026-07-12T09:45', calendar: '2026-07-13', time: '09:45', period: '2026-08' }[view]
        class Settings {}
        for (const [key, value] of Object.entries(options)) Object.defineProperty(Settings.prototype, key, {
          get() { reads[key]++; return value }
        })
        try {
          window.field = createDatePickerInput(document.querySelector('#mount'), {
            view, value: initial, format: 'iso',
            get options() { optionReads++; return structural ? new Settings() : options },
            onChange(_value, reason) { window.changes.push(reason) }
          })
        } catch (error) {
          return { error: String(error), text, invalid, valid }
        }
        window.readModel = () => {
          const value = window.field.value
          if (Array.isArray(value)) return value.map(date => formatDateText(date, 'iso')).join(', ')
          return value instanceof Date ? formatDateText(value, 'iso', true) : value
        }
        return { text, invalid, valid, optionReads, reads, keys: Object.keys(options) }
      }, { view, structural })
      assert.equal(expected.error, undefined, view)
      assert.equal(expected.optionReads, 1)
      assert.deepEqual(expected.reads, Object.fromEntries(expected.keys.map(key => [key, structural ? 1 : 0])))
      const input = page.locator('#mount input')
      assert.equal(await input.inputValue(), expected.text)
      const before = await page.evaluate(() => readModel())
      assert.equal(before, expected.text)
      await input.fill(expected.invalid)
      await input.press('Enter')
      assert.deepEqual(await page.evaluate(() => ({
        valid: field.input.validity.valid, changes, model: readModel()
      })), { valid: false, changes: [], model: before })
      await input.fill(expected.valid)
      await input.press('Enter')
      assert.deepEqual(await page.evaluate(() => ({
        valid: field.input.validity.valid, text: field.input.value, changes, model: readModel()
      })), { valid: true, text: expected.valid, changes: ['input'], model: expected.valid })
    })
  } finally { await browser.close() }
})
