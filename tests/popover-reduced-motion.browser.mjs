import assert from 'node:assert/strict'
import { test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

test('reduced motion keeps repeated popup placement inside a narrow viewport', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce', timezoneId: 'UTC' })
    await page.goto(url)
    const geometry = await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      document.body.replaceChildren()
      const host = document.createElement('div')
      host.style.cssText = 'position:absolute;left:37px;top:300px;width:246px'
      document.body.append(host)
      const picker = new CalendarDatePicker(host, { now: () => new Date(2026, 9, 9), clearable: true })
      picker.open()
      const measurements = []
      for (let attempt = 0; attempt < 4; attempt += 1) {
        window.dispatchEvent(new Event('resize'))
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        const box = host.querySelector('[role="dialog"]').getBoundingClientRect()
        measurements.push({ left: box.left, right: box.right, top: box.top, bottom: box.bottom })
      }
      picker.destroy()
      return measurements
    })
    for (const box of geometry) {
      assert.ok(box.left >= 0 && box.right <= 320 && box.top >= 0 && box.bottom <= 640,
        `Popup must remain in the viewport after every placement: ${JSON.stringify(geometry)}`)
    }
  } finally {
    await browser.close()
  }
})
