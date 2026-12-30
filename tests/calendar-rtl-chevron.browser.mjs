import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

// Read the rendered icon, not its border/rotation implementation. A chevron
// has a narrow tip on one side and two separated endpoints opposite it.
async function chevronDirection(page, button) {
  const screenshot = await button.screenshot({ animations: 'disabled' })
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width; canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    const points = []
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const index = (y * canvas.width + x) * 4
      if (data[index] > 170 && data[index + 1] < 100 && data[index + 2] > 170) points.push([x, y])
    }
    if (!points.length) throw new Error('Chevron pixels not found')
    const bounds = axis => [Math.min(...points.map(point => point[axis])), Math.max(...points.map(point => point[axis]))]
    const edgeSpan = (axis, end) => {
      const [min, max] = bounds(axis)
      const edge = end ? max : min
      const values = points.filter(point => Math.abs(point[axis] - edge) <= (max - min) * .25).map(point => point[1 - axis])
      return Math.max(...values) - Math.min(...values)
    }
    const horizontal = edgeSpan(0, false) - edgeSpan(0, true)
    const vertical = edgeSpan(1, false) - edgeSpan(1, true)
    if (Math.max(Math.abs(horizontal), Math.abs(vertical)) < 3) throw new Error('Chevron direction is ambiguous')
    return Math.abs(horizontal) > Math.abs(vertical)
      ? horizontal > 0 ? 'right' : 'left'
      : vertical > 0 ? 'down' : 'up'
  }, screenshot.toString('base64'))
}

for (const family of ['calendar-inline', 'calendar-popup', 'period']) {
  test(`${family} navigation arrows follow inherited RTL and caption arrows stay vertical`, async () => {
    const { browser, url } = await launchTestBrowser()
    try {
      const page = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 3, timezoneId: 'UTC', reducedMotion: 'reduce' })
      await page.goto(url)
      await page.evaluate(async family => {
        const { CalendarDatePicker, createPeriodPicker } = await import('./dist/index.js')
        const outer = document.createElement('div')
        outer.id = 'direction-fixture'
        outer.dir = 'ltr'
        outer.style.width = '380px'
        const host = document.createElement('div')
        outer.append(host)
        document.body.replaceChildren(outer)
        const changes = []
        const onChange = (value, reason) => changes.push([value, reason])
        const picker = family === 'period'
          ? createPeriodPicker(host, { view: 'calendar', precision: 'month', value: '2026-07', locale: 'en-US', onChange })
          : new CalendarDatePicker(host, { inline: family === 'calendar-inline', monthYearNavigation: true, value: new Date(2026, 6, 14), locale: 'en-US', onChange })
        if (family === 'calendar-popup') picker.open()
        window.fixture = { picker, outer, changes, initial: String(picker.value) }
      }, family)
      // Highlight the icon only so the actual screenshots can be measured
      // independently of font colors, backgrounds or caption text.
      await page.addStyleTag({ content: '.sdp-calendar__nav::before, .sdp-calendar__caption::after { color: #ff00ff !important }' })
      const root = page.locator('#direction-fixture')
      const header = () => root.locator('.sdp-calendar__header:visible')
      const period = family === 'period'
      for (const dir of ['ltr', 'rtl', 'ltr']) {
        await root.evaluate((el, dir) => { el.dir = dir }, dir)
        const previous = header().getByRole('button', { name: period ? 'Previous year' : 'Previous month', exact: true })
        const next = header().getByRole('button', { name: period ? 'Next year' : 'Next month', exact: true })
        const caption = header().locator('.sdp-calendar__caption')
        const prevBox = await previous.boundingBox()
        const nextBox = await next.boundingBox()
        assert.equal(prevBox.x > nextBox.x, dir === 'rtl', family + ' visual order')
        assert.equal(await chevronDirection(page, previous), dir === 'rtl' ? 'right' : 'left', family + '/' + dir + ' previous')
        assert.equal(await chevronDirection(page, next), dir === 'rtl' ? 'left' : 'right', family + '/' + dir + ' next')
        assert.equal(await chevronDirection(page, caption), 'down', family + '/' + dir + ' collapsed caption')
        await previous.click()
        assert.equal(await caption.textContent(), period ? '2025' : 'June 2026')
        await next.click()
        assert.equal(await caption.textContent(), period ? '2026' : 'July 2026')
        await caption.click()
        const expanded = period ? caption : header().locator('.sdp-calendar__caption')
        if (!period) {
          assert.equal(await chevronDirection(page, expanded), 'down', family + '/' + dir + ' embedded period collapsed')
          await expanded.click()
        }
        assert.equal(await expanded.getAttribute('aria-expanded'), 'true')
        assert.equal(await chevronDirection(page, expanded), 'up', family + '/' + dir + ' expanded caption')
        await expanded.click()
        assert.equal(await chevronDirection(page, expanded), 'down', family + '/' + dir + ' recollapsed caption')
        if (!period) await root.locator('.sdp-calendar__back').click()
        const state = await page.evaluate(() => ({ value: String(fixture.picker.value), initial: fixture.initial, changes: fixture.changes }))
        assert.equal(state.value, state.initial, 'navigation does not select')
        assert.deepEqual(state.changes, [], 'navigation does not publish selection')
      }
      await page.evaluate(() => fixture.picker.destroy())
    } finally { await browser.close() }
  })
}
