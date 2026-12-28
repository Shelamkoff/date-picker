import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { expect } from '@playwright/test'
import { launchTestBrowser, chooseDemoOption } from './browser-support.mjs'

test('Graphite demo uses real Palm UI controls and every selection family works', async () => {
  const { browser, url } = await launchTestBrowser({ rootDirectory: process.env.DEMO_SITE_DIR })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('body')).toHaveAttribute('data-demo-ready', 'true', { timeout: 15_000 })
    await expect(page.locator('html')).toHaveAttribute('data-palm-theme', 'graphite')
    await expect(page.locator('#theme-toggle')).toHaveCount(0)
    await expect(page.locator('.hero,.metrics')).toHaveCount(0)
    const css = await page.locator('link[rel="stylesheet"]').evaluateAll(nodes => nodes.map(node => node.href))
    assert.equal(css.length, 5)
    for (const href of css) assert.equal((await page.request.get(href)).status(), 200, 'Missing CSS: ' + href)
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--palm-color-bg-canvas').trim()), '#191919')
    await expect(page.locator('.palm-ui-selectbox')).toHaveCount(5)
    await expect(page.locator('input[type="checkbox"].palm-ui-checkbox__input')).toHaveCount(11)
    assert.equal(await page.locator('select:not(.palm-ui-sr-only)').count(), 0)
    assert.equal(await page.locator('input[type="checkbox"]:not(.palm-ui-checkbox__input)').count(), 0)
    for (const selector of ['#calendar-single .sdp-datepicker', '#calendar-range .sdp-datepicker', '#calendar-multiple .sdp-datepicker', '#playground-picker .sdp-datepicker', '#time-demo .sdp-wheel', '#month-demo .sdp-period', '#year-demo .sdp-wheel', '#date-input-demo input', '#time-input-demo input', '#range-input-demo input', '#period-input-demo input']) {
      assert.ok(await page.locator(selector).count(), 'Missing demo: ' + selector)
    }

    const output = 'layout-audit/' + (process.env.BROWSER ?? 'chromium')
    mkdirSync(output, { recursive: true })
    // Inspect the actual scrollport, not just the committed value or a
    // full-page screenshot that may rasterize offscreen wheel content.
    for (const [selector, value] of [
      ['#time-demo .sdp-wheel[aria-label="Hours"]', '9'],
      ['#time-demo .sdp-wheel[aria-label="Minutes"]', '30'],
      ['#year-demo .sdp-wheel[aria-label="Year"]', '2026'],
      ['#playground-picker .sdp-wheel[aria-label="Minutes"]', '30'],
    ]) {
      const wheel = page.locator(selector)
      await wheel.scrollIntoViewIfNeeded()
      await expect.poll(() => wheel.evaluate(element => {
        const selected = element.querySelector('[role="option"][aria-selected="true"]')
        const view = element.getBoundingClientRect()
        const row = selected?.getBoundingClientRect()
        return row ? { value: selected.dataset.value, centered: Math.abs(row.top + row.height / 2 - view.top - view.height / 2) <= 1 } : null
      })).toEqual({ value, centered: true })
    }
    await page.locator('#more-pickers').scrollIntoViewIfNeeded()
    await page.screenshot({path: output + '/graphite-periods.png'})
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({path: output + '/graphite-desktop.png', fullPage:true})
    const selection = page.getByRole('combobox', { name: 'Selection', exact: true })
    await selection.focus()
    await selection.press('ArrowDown')
    const list = page.locator('#cal-mode').getByRole('listbox')
    await expect(list).toBeVisible()
    await expect(list.getByRole('option', { name: 'Range' })).toHaveAttribute('aria-selected', 'true')
    await page.screenshot({path: output + '/graphite-select-open.png'})
    await page.keyboard.press('Escape')
    await expect(selection).toBeFocused()
    await chooseDemoOption(page,'cal-mode','Multiple')
    await expect(page.locator('#cal-months')).toBeDisabled()
    await chooseDemoOption(page,'cal-mode','Range')
    await expect(page.locator('#cal-months')).toBeEnabled()
    await page.locator('#cal-inline').uncheck()
    await page.locator('#cal-inline').focus()
    await page.keyboard.press('Space')
    await expect(page.locator('#cal-inline')).toBeChecked()
    await expect(page.locator('#cal-live .sdp-datepicker--inline')).toBeVisible()
    await page.locator('#cal-months').check()
    await expect(page.locator('#cal-live .sdp-calendar__grid--next')).toBeVisible()
    await chooseDemoOption(page,'opt-step','15 min')
    await page.locator('#opt-inline').check()
    await expect(page.locator('#playground-picker .sdp-datepicker--inline')).toBeVisible()

    await page.locator('#time-input-demo input').fill('09:31')
    await page.locator('#time-input-demo input').press('Enter')
    await expect(page.locator('#time-input-demo input')).toHaveAttribute('aria-invalid', 'true')
    await page.locator('#time-input-demo input').fill('09:45')
    await page.evaluate(() => document.querySelector('#example-form').requestSubmit())
    await expect(page.locator('#form-result')).toContainText('"time": "09:45"')
    await page.evaluate(() => document.querySelector('#example-form').reset())
    await expect(page.locator('#time-input-demo input')).toHaveValue('09:30')

    for (const width of [320, 375, 768]) {
      await page.setViewportSize({ width, height: 800 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Page overflow at ' + width)
      const control = page.getByRole('combobox', { name: 'Locale', exact: true })
      await control.scrollIntoViewIfNeeded()
      await control.click()
      const dropdown = page.locator('#cal-locale .palm-ui-selectbox-dropdown')
      await expect(dropdown).toBeVisible()
      const bounds = await dropdown.boundingBox()
      assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= width + 1, 'Select popup overflow at ' + width)
      assert.ok(bounds.y >= -1 && bounds.y + bounds.height <= 801, 'Select popup vertical overflow at ' + width)
      if (width === 375) await page.screenshot({path: output + '/graphite-mobile-select.png'})
      await page.keyboard.press('Escape')
      await expect(control).toBeFocused()
    }
    await page.setViewportSize({ width: 375, height: 800 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({path: output + '/graphite-mobile.png', fullPage:true})
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})
