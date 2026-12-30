import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('trusted Enter commits a draft but does not close a panel opened or reopened by the change callback', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1000, height: 800 } })
    await page.route(new URL('typed-enter.html', url).href, route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount"></div>'
    }))
    await page.goto(new URL('typed-enter.html', url).href)
    for (const view of ['wheel', 'calendar', 'time', 'period']) for (const initiallyOpen of [true, false]) for (const reopen of [true, false]) await t.test(view + ':' + initiallyOpen + ':' + reopen, async () => {
      const fixture = await page.evaluate(async ({ view, initiallyOpen, reopen }) => {
        const { createDatePickerInput, localDate } = await import('./dist/index.js')
        window.field?.destroy()
        const initial = view === 'time' ? '09:30' : view === 'period' ? '2026-07' : localDate(2026, 6, 12)
        const next = view === 'time' ? '09:45' : view === 'period' ? '2026-08' : '2026-07-14'
        window.changes = []; window.trusted = false
        const field = createDatePickerInput(document.querySelector('#mount'), {
          view, value: initial, format: 'iso', onChange(value, reason) {
            window.changes.push(reason)
            if (reopen) {
              field.close()
              field.open()
            }
          }
        })
        window.field = field
        field.input.addEventListener('keydown', event => { if (event.key === 'Enter') window.trusted = event.isTrusted })
        field.focus()
        if (initiallyOpen) field.open()
        return next
      }, { view, initiallyOpen, reopen })
      const input = page.locator('#mount input')
      await input.fill(fixture)
      await input.press('Enter')
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 30)))
      const actual = await page.evaluate(() => ({
        text: field.input.value, valid: field.input.validity.valid, changes, trusted,
        open: field.input.getAttribute('aria-expanded') === 'true',
        visible: !field.element.querySelector('[role=dialog]').hidden
      }))
      assert.deepEqual(actual, { text: fixture, valid: true, changes: ['input'], trusted: true, open: reopen, visible: reopen }, view + ':' + reopen)
    })
  } finally { await browser.close() }
})
