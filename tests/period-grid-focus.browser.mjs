import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

for (const precision of ['month', 'year']) {
  test(`rebuilding the ${precision} grid restores only unclaimed focus`, async () => {
    const page = await browser.newPage()
    try {
      const fixture = new URL('period-focus.html', url).href
      await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main><button>Other control</button>' }))
      await page.goto(fixture)
      const result = await page.evaluate(async precision => {
        const { PeriodPicker } = await import('./dist/index.js')
        const host = document.querySelector('main'), outside = document.querySelector('button')
        const value = precision === 'month' ? '2026-03' : '2026'
        const picker = new PeriodPicker(host, { precision, value, locale: 'en-US' })
        picker.focus()
        picker.update({ locale: 'fr-FR' })
        const restored = host.contains(document.activeElement) && document.activeElement.value === value
        let transferred = false
        document.activeElement.addEventListener('blur', () => {
          outside.focus()
          transferred = document.activeElement === outside
        }, { once: true })
        picker.update({ locale: 'de-DE' })
        const retained = transferred ? document.activeElement === outside
          : host.contains(document.activeElement) && document.activeElement.value === value
        picker.destroy()
        return { restored, transferred, retained }
      }, precision)
      assert.equal(result.restored, true)
      // Some engines do not fire blur when removing a focused node.
      if ((process.env.BROWSER ?? 'chromium') === 'chromium') assert.equal(result.transferred, true)
      assert.equal(result.retained, true)
    } finally { await page.close() }
  })
}

test('leaving the year chooser respects newer focus on selection and Escape', async () => {
  const page = await browser.newPage()
  try {
    const fixture = new URL('period-chooser.html', url).href
    await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main><button>Other control</button>' }))
    for (const key of ['Enter', 'Escape']) {
      for (const redirect of [false, true]) {
        await page.goto(fixture)
        await page.evaluate(async () => {
          const { PeriodPicker } = await import('./dist/index.js')
          new PeriodPicker(document.querySelector('main'), { precision: 'month', value: '2026-03' })
        })
        await page.locator('button[aria-expanded]').click()
        await page.evaluate(redirect => {
          const outside = document.querySelector('body > button')
          window.transferred = false
          if (redirect) document.activeElement.addEventListener('blur', () => {
            outside.focus()
            window.transferred = document.activeElement === outside
          }, { once: true })
        }, redirect)
        await page.keyboard.press(key)
        const result = await page.evaluate(() => ({
          transferred: window.transferred, outside: document.activeElement === document.querySelector('body > button'),
          caption: document.activeElement.hasAttribute('aria-expanded'), month: document.activeElement.matches('main button[tabindex="0"]') && /^2026-\d{2}$/.test(document.activeElement.value),
        }))
        if (redirect && (process.env.BROWSER ?? 'chromium') === 'chromium') assert.equal(result.transferred, true)
        assert.equal(result.transferred ? result.outside : key === 'Escape' ? result.caption : result.month, true, JSON.stringify({ key, redirect, result }))
      }
    }
  } finally { await page.close() }
})
