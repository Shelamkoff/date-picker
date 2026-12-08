import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { expect } from '@playwright/test'
import { launchTestBrowser } from './browser-support.mjs'

test('Palm UI demo assets, themes and every selection family work in the assembled page', async () => {
  const { browser, url } = await launchTestBrowser({ rootDirectory: process.env.DEMO_SITE_DIR })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url, { waitUntil: 'networkidle' })
    await expect(page.locator('body')).toHaveAttribute('data-demo-ready', 'true')
    const css = await page.locator('link[rel="stylesheet"]').evaluateAll(nodes => nodes.map(node => node.href))
    assert.equal(css.length, 4)
    for (const href of css) assert.equal((await page.request.get(href)).status(), 200, 'Missing CSS: ' + href)
    const themed = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      const button = getComputedStyle(document.querySelector('.hero-actions .palm-ui-button--primary'))
      return { canvas: style.getPropertyValue('--palm-color-bg-canvas').trim(), foreground: style.getPropertyValue('--palm-button-primary-foreground').trim(), button: button.display, background: button.backgroundColor, foregroundColor: button.color, expected: style.getPropertyValue('--palm-button-primary-background').trim() }
    })
    assert.ok(themed.canvas && themed.foreground, 'Palm UI design tokens were not loaded')
    // Flex items are blockified by CSS layout; inline-flex computes to flex
    // inside .hero-actions. Verify both the actual layout and its token color.
    assert.ok(['inline-flex', 'flex'].includes(themed.button), 'Palm UI button styles were not loaded')
    assert.ok(themed.expected && themed.background !== 'rgba(0, 0, 0, 0)')
    assert.equal(await page.evaluate(() => {
      const probe = document.createElement('span')
      probe.style.backgroundColor = 'var(--palm-button-primary-background)'
      document.body.append(probe)
      const expected = getComputedStyle(probe).backgroundColor
      probe.remove()
      return getComputedStyle(document.querySelector('.hero-actions .palm-ui-button--primary')).backgroundColor === expected
    }), true, 'Primary button must use the Palm UI theme token')
    for (const selector of ['#hero-picker .sdp-calendar__grid', '#calendar-single .sdp-datepicker', '#calendar-range .sdp-datepicker', '#calendar-multiple .sdp-datepicker', '#playground-picker .sdp-datepicker', '#time-demo .sdp-wheel', '#month-demo .sdp-period', '#year-demo .sdp-wheel', '#demo-extended-calendar .sdp-calendar__grid', '#date-input-demo input', '#time-input-demo input', '#range-input-demo input', '#period-input-demo input']) {
      assert.ok(await page.locator(selector).count(), 'Missing demo: ' + selector)
    }
    await expect(page.locator('#demo-extended-calendar .sdp-calendar__grid--next')).toBeVisible()
    await page.locator('#theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-palm-theme', 'paper')
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--palm-color-bg-canvas').trim()), themed.canvas)
    await page.locator('#theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-palm-theme', 'midnight')
    await page.locator('#time-input-demo input').fill('09:31')
    await page.locator('#time-input-demo input').press('Enter')
    await expect(page.locator('#time-input-demo input')).toHaveAttribute('aria-invalid', 'true')
    await page.locator('#time-input-demo input').fill('09:45')
    await page.evaluate(() => document.querySelector('#example-form').requestSubmit())
    await expect(page.locator('#form-result')).toContainText('"time": "09:45"')
    await page.evaluate(() => document.querySelector('#example-form').reset())
    await expect(page.locator('#time-input-demo input')).toHaveValue('09:30')
    await page.locator('#cal-inline').check()
    await page.locator('#cal-months').check()
    await expect(page.locator('#cal-live .sdp-calendar__grid--next')).toBeVisible()
    await page.locator('#opt-inline').check()
    await expect(page.locator('#playground-picker .sdp-datepicker--inline')).toBeVisible()
    const output = 'layout-audit/' + (process.env.BROWSER ?? 'chromium')
    mkdirSync(output, { recursive: true })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({path: output + '/palm-demo-desktop.png'})
    for (const width of [320, 375, 768]) {
      await page.setViewportSize({ width, height: 800 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Page overflow at ' + width)
    }
    await page.screenshot({path: output + '/palm-demo-mobile.png'})
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})
