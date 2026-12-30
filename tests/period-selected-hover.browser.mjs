import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

const themes = [
  { theme: 'dark', selectedColor: 'rgb(0, 0, 0)', selectedBackground: 'rgb(95, 209, 122)', hover: 'rgb(25, 28, 30)' },
  { theme: 'light', selectedColor: 'rgb(255, 255, 255)', selectedBackground: 'rgb(24, 89, 201)', hover: 'rgb(233, 236, 236)' },
]

async function paints(option) {
  return option.evaluate(element => {
    const { color, backgroundColor: background } = getComputedStyle(element)
    const luminance = rgb => {
      const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map(Number)
        .map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      return .2126 * r + .7152 * g + .0722 * b
    }
    const a = luminance(color), b = luminance(background)
    return { selected: element.getAttribute('aria-pressed'), color, background, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) }
  })
}

async function mount(page, theme, family) {
  await page.evaluate(async ({ theme, family }) => {
    const { CalendarDatePicker, createPeriodPicker } = await import('./dist/index.js')
    // Exercise the standalone library defaults, not demo-level Palm tokens.
    for (const link of document.querySelectorAll('link[rel=stylesheet]')) {
      if (!link.href.endsWith('/src/style.css')) link.remove()
    }
    document.body.className = ''
    document.body.replaceChildren()
    const host = document.createElement('div')
    host.id = 'period-fixture'
    host.style.width = '360px'
    if (theme === 'light') host.dataset.sdpTheme = 'light'
    document.body.append(host)
    const changes = []
    const picker = family === 'embedded'
      ? new CalendarDatePicker(host, { inline: true, monthYearNavigation: true, locale: 'en-US', value: new Date(2026, 6, 14), onChange: (value, reason) => changes.push([value, reason]) })
      : createPeriodPicker(host, { view: 'calendar', precision: family, locale: 'en-US',
        value: family === 'month' ? '2026-07' : '2026', onChange: (value, reason) => changes.push([value, reason]) })
    window.fixture = { picker, changes, initial: String(picker.value) }
  }, { theme, family })
  if (family === 'embedded') await page.locator('#period-fixture .sdp-calendar__caption').click()
}

for (const family of ['month', 'year', 'embedded']) {
  test(`selected ${family} period remains legible while hovered in both stock themes`, async () => {
    const { browser, url } = await launchTestBrowser()
    try {
      const page = await browser.newPage({ viewport: { width: 900, height: 650 }, timezoneId: 'UTC', forcedColors: 'none', reducedMotion: 'reduce' })
      for (const config of themes) {
        const { theme, selectedColor, selectedBackground, hover } = config
        await page.goto(url)
        await mount(page, theme, family)
        const initialLabel = family === 'year' ? '2026' : 'July'
        const nextLabel = family === 'year' ? '2027' : 'August'
        const root = page.locator('#period-fixture')
        const option = label => root.locator('.sdp-period__cell').filter({ hasText: new RegExp(`^${label}$`) })
        const selected = option(initialLabel)
        const next = option(nextLabel)
        await page.mouse.move(890, 640)
        const initial = await paints(selected)
        assert.deepEqual({ selected: initial.selected, color: initial.color, background: initial.background },
          { selected: 'true', color: selectedColor, background: selectedBackground }, `${family}/${theme} stock selected state`)
        assert.ok(initial.ratio >= 4.5)
        await selected.hover()
        assert.deepEqual(await paints(selected), initial, `${family}/${theme} pointer hover must retain selected ink and fill`)
        await next.hover()
        const ordinaryHover = await paints(next)
        assert.equal(ordinaryHover.selected, 'false')
        assert.equal(ordinaryHover.background, hover, 'unselected hover feedback is unchanged')
        assert.ok(ordinaryHover.ratio >= 4.5)
        await next.click()
        if (family === 'embedded') {
          assert.equal(await root.locator('.sdp-calendar__caption:visible').textContent(), 'August 2026')
          const state = await page.evaluate(() => ({ value: String(fixture.picker.value), initial: fixture.initial, changes: fixture.changes }))
          assert.equal(state.value, state.initial, 'calendar navigation does not change selection')
          assert.deepEqual(state.changes, [])
        } else {
          const value = family === 'year' ? '2027' : '2026-08'
          assert.deepEqual(await paints(next), initial, `${family}/${theme} clicking hovered option retains selected paint`)
          await page.mouse.move(890, 640)
          assert.deepEqual(await paints(next), initial)
          assert.deepEqual(await page.evaluate(() => ({ value: fixture.picker.value, changes: fixture.changes })),
            { value, changes: [[value, 'select']] })
        }
        await page.evaluate(() => fixture.picker.destroy())
      }
    } finally { await browser.close() }
  })
}
