import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('native outside interaction commits a draft but does not close a new panel from its callback', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1000, height: 900 } })
    const fixture = new URL('outside-draft.html', url).href
    await page.route(fixture, route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width:330px"></div><div id="outside" style="position:fixed;right:10px;bottom:10px;width:100px;height:80px">Outside</div><button id="outside-focus" style="position:fixed;right:10px;bottom:110px">Focus outside</button>'
    }))
    await page.goto(fixture)
    for (const view of ['wheel', 'calendar', 'time', 'period']) for (const activation of ['pointer', 'focus']) for (const reopen of [true, false]) await t.test(view + ':' + activation + ':' + reopen, async () => {
      const expected = await page.evaluate(async ({ view, reopen }) => {
        const { createDatePickerInput, localDate } = await import('./dist/index.js')
        window.field?.destroy()
        const initial = view === 'time' ? '09:30' : view === 'period' ? '2026-07' : localDate(2026, 6, 12)
        const next = view === 'time' ? '09:45' : view === 'period' ? '2026-08' : '2026-07-14'
        window.changes = []
        window.trusted = false
        const field = createDatePickerInput(document.querySelector('#mount'), {
          view, value: initial, format: 'iso', onChange(value, reason) {
            changes.push(reason)
            if (reopen) {
              field.close()
              field.open()
            }
          }
        })
        window.field = field
        document.querySelector('#outside').onpointerdown = event => { window.trusted = event.isTrusted }
        document.querySelector('#outside-focus').onfocus = event => { window.trusted = event.isTrusted }
        field.focus()
        field.open()
        return next
      }, { view, reopen })
      await page.locator('#mount input').fill(expected)
      if (activation === 'pointer') await page.locator('#outside').click()
      else await page.locator('#outside-focus').focus()
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 30)))
      const actual = await page.evaluate(() => ({
        text: field.input.value, valid: field.input.validity.valid, changes, trusted,
        open: field.input.getAttribute('aria-expanded') === 'true',
        visible: !field.element.querySelector('[role=dialog]').hidden
      }))
      assert.deepEqual(actual, { text: expected, valid: true, changes: ['input'], trusted: true, open: reopen, visible: reopen })
      if (reopen) {
        await page.locator('#outside').click()
        assert.deepEqual(await page.evaluate(() => ({
          changes, open: field.input.getAttribute('aria-expanded') === 'true',
          visible: !field.element.querySelector('[role=dialog]').hidden
        })), { changes: ['input'], open: false, visible: false })
      }
    })
  } finally { await browser.close() }
})
