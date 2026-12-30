import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

// This native visual oracle is calibrated to Chromium's forced-colors
// emulation, including its automatic text backplates.
const chromiumOnly = { skip: (process.env.BROWSER ?? 'chromium') !== 'chromium' ? 'Chromium forced-colors emulation' : false }

test('forced colors keep selected calendar ranges, period selections, today and keyboard focus visible', chromiumOnly, async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    for (const colorScheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: 1150, height: 850 }, timezoneId: 'UTC', forcedColors: 'active', colorScheme, reducedMotion: 'reduce' })
      await page.goto(url)
      await page.evaluate(async () => {
        const { CalendarDatePicker, createPeriodPicker, DatePicker } = await import('./dist/index.js')
        document.body.replaceChildren()
        const outer = document.createElement('div')
        outer.style.cssText = 'display:flex;gap:12px;align-items:flex-start;padding:12px'
        document.body.append(outer)
        const host = id => {
          const element = document.createElement('div')
          element.id = id
          element.style.width = '350px'
          outer.append(element)
          return element
        }
        const calendarHost = host('calendar')
        const periodHost = host('period')
        const wheelHost = host('wheel')
        const calendar = new CalendarDatePicker(calendarHost, {
          inline: true, mode: 'range', value: { start: new Date(2026, 6, 14), end: new Date(2026, 6, 18) },
          locale: 'en-US', now: () => new Date(2026, 6, 9),
        })
        const period = createPeriodPicker(periodHost, { view: 'calendar', precision: 'month', value: '2026-07', locale: 'en-US' })
        const preceding = document.createElement('button')
        preceding.textContent = 'Before wheel'
        wheelHost.append(preceding)
        const wheel = new DatePicker(wheelHost, { inline: true, value: new Date(2026, 6, 25), locale: 'en-US' })
        const probe = document.createElement('span')
        probe.style.cssText = 'position:fixed;left:-100px;top:-100px;color:ButtonText;background-color:Highlight;border:1px solid CanvasText'
        document.body.append(probe)
        const style = (element, pseudo) => {
          const css = getComputedStyle(element, pseudo)
          return { color: css.color, background: css.backgroundColor, border: css.borderTopStyle, borderColor: css.borderTopColor,
            borderWidth: parseFloat(css.borderTopWidth), outline: css.outlineStyle, outlineColor: css.outlineColor,
            outlineWidth: parseFloat(css.outlineWidth), shadow: css.boxShadow, fontWeight: css.fontWeight }
        }
        const readDay = label => {
          const button = [...calendarHost.querySelectorAll('button[data-day-ordinal]')].find(element => !element.classList.contains('is-outside') && element.textContent === String(label))
          return { ...style(button), range: style(button.parentElement, '::before'), selected: button.parentElement.getAttribute('aria-selected') }
        }
        window.states = {
          calendar, period, wheel, readDay, style,
          periodStyles: () => ({ selected: style(periodHost.querySelector('[aria-pressed=true]')), other: style(periodHost.querySelector('[aria-pressed=false]')) }),
          wheelStyles: () => ({ focus: document.activeElement.matches(':focus-visible'), wheel: style(document.activeElement), band: style(wheelHost.querySelector('.sdp-datepicker__highlight')) }),
          palette: () => style(probe),
        }
      })
      const palette = await page.evaluate(() => states.palette())
      assert.equal(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), true)
      const committed = await page.evaluate(() => ({ start: states.readDay(14), middle: states.readDay(16), end: states.readDay(18), other: states.readDay(19), today: states.readDay(9), period: states.periodStyles() }))
      for (const endpoint of [committed.start, committed.end]) {
        assert.equal(endpoint.border, 'solid', colorScheme + ' selected endpoint outline')
        assert.equal(endpoint.borderColor, palette.background)
        assert.ok(endpoint.borderWidth >= 2)
        assert.match(endpoint.background, /rgba\(.+, 0\)$/)
        assert.equal(endpoint.color, palette.color, colorScheme + ' selected endpoint native text')
        assert.equal(endpoint.selected, 'true')
      }
      assert.equal(committed.middle.range.border, 'solid', colorScheme + ' selected range interior')
      assert.equal(committed.middle.range.borderColor, palette.background)
      assert.ok(committed.middle.range.borderWidth >= 2)
      assert.equal(committed.middle.color, palette.color)
      assert.equal(committed.middle.selected, 'true')
      assert.equal(committed.other.selected, 'false')
      assert.equal(committed.other.range.border, 'none', 'unselected date does not inherit range outline')
      assert.equal(committed.today.border, 'solid')
      assert.ok(committed.today.borderWidth > 0)
      assert.equal(committed.today.borderColor, committed.today.color)
      assert.equal(committed.period.selected.border, 'solid', 'selected period uses system Highlight')
      assert.equal(committed.period.selected.borderColor, palette.background)
      assert.ok(committed.period.selected.borderWidth >= 2)
      assert.equal(committed.period.selected.color, palette.color)
      assert.equal(committed.period.other.border, 'none')
      // Real selection then hover starts a new range without committing it.
      const day = number => page.locator('#calendar .sdp-calendar__day:not(.is-outside)').filter({ hasText: new RegExp(`^${number}$`) })
      await day(16).hover()
      const hovered = await page.evaluate(() => states.readDay(16))
      assert.equal(hovered.color, palette.color)
      assert.match(hovered.background, /rgba\(.+, 0\)$/, 'hover does not cover the selected range strip')
      await day(20).click()
      await day(23).hover()
      const preview = await page.evaluate(() => ({ start: states.readDay(20), middle: states.readDay(22), end: states.readDay(23), other: states.readDay(24), value: states.calendar.value.end }))
      assert.equal(preview.value, null)
      assert.equal(preview.start.borderColor, palette.background)
      assert.equal(preview.middle.range.border, 'dashed', 'pending range is visually distinct')
      assert.equal(preview.middle.range.borderColor, palette.background)
      assert.ok(preview.middle.range.borderWidth > 0)
      assert.notEqual(preview.middle.range.background, palette.background)
      assert.equal(preview.middle.selected, 'false')
      assert.equal(preview.end.range.border, 'dashed')
      assert.match(preview.end.background, /rgba\(.+, 0\)$/, 'hover does not cover the pending range')
      assert.equal(preview.other.range.border, 'none')
      await day(23).click()
      const selected = await page.evaluate(() => ({ middle: states.readDay(22), end: states.calendar.value.end?.getDate() }))
      assert.equal(selected.end, 23)
      assert.equal(selected.middle.range.border, 'solid')
      assert.equal(selected.middle.range.borderColor, palette.background)
      assert.equal(selected.middle.selected, 'true')
      await page.locator('#period .sdp-period__cell').filter({ hasText: /^August$/ }).click()
      assert.equal(await page.evaluate(() => states.period.value), '2026-08')
      assert.equal((await page.evaluate(() => states.periodStyles())).selected.borderColor, palette.background)
      await page.getByRole('button', { name: 'Before wheel' }).focus()
      await page.keyboard.press('Tab')
      const wheel = await page.evaluate(() => states.wheelStyles())
      assert.equal(wheel.focus, true)
      assert.equal(wheel.wheel.outline, 'solid', 'wheel native keyboard focus has a visible outline')
      assert.ok(wheel.wheel.outlineWidth >= 2)
      assert.equal(wheel.wheel.outlineColor, palette.background)
      assert.equal(wheel.band.border, 'solid', 'wheel selection band remains visible')
      assert.equal(wheel.band.borderColor, palette.borderColor)
      assert.ok(wheel.band.borderWidth > 0)
      // Normal theme must retain existing colored fills, outlines and shadow.
      await page.emulateMedia({ forcedColors: 'none', colorScheme })
      const standard = await page.evaluate(() => ({ today: states.readDay(9), range: states.readDay(22), period: states.periodStyles(), wheel: states.wheelStyles() }))
      assert.notEqual(standard.today.shadow, 'none')
      assert.equal(standard.today.border, 'none')
      assert.notEqual(standard.range.range.background, palette.background)
      assert.notEqual(standard.period.selected.background, standard.period.other.background)
      assert.equal(standard.wheel.wheel.outline, 'none')
      assert.notEqual(standard.wheel.wheel.shadow, 'none')
      assert.equal(standard.wheel.band.border, 'none')
      await page.close()
    }
  } finally { await browser.close() }
})

// Width of the actual rendered preview glyph in a central screenshot region.
// System colors can invert, so measure contrast from the local background.
async function glyphMetrics(page, screenshot) {
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width; canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    const rgb = (x, y) => {
      const index = (y * canvas.width + x) * 4
      return [data[index], data[index + 1], data[index + 2]]
    }
    const startX = Math.floor(canvas.width * .2), endX = Math.ceil(canvas.width * .8)
    const startY = Math.floor(canvas.height * .25), endY = Math.ceil(canvas.height * .75)
    const background = rgb(startX, startY)
    let min = Infinity, max = -Infinity, top = Infinity, bottom = -Infinity, ink = 0
    for (let y = startY; y < endY; y++) for (let x = startX; x < endX; x++) {
      if (Math.max(...rgb(x, y).map((value, index) => Math.abs(value - background[index]))) > 85) {
        min = Math.min(min, x); max = Math.max(max, x)
        top = Math.min(top, y); bottom = Math.max(bottom, y); ink++
      }
    }
    if (!Number.isFinite(min)) throw new Error('No visible preview glyph')
    const width = max - min + 1, height = bottom - top + 1
    return { width, height, ink, density: ink / (width * height) }
  }, screenshot.toString('base64'))
}

test('forced colors render one digit for a pending wheel preview, preserving geometry and native active option', chromiumOnly, async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const results = {}
    for (const forcedColors of ['none', 'active']) {
      const page = await browser.newPage({ forcedColors, timezoneId: 'UTC', deviceScaleFactor: 3, viewport: { width: 550, height: 300 }, reducedMotion: 'reduce' })
      // Only the visual snapshot holds the browser clock. Native key input,
      // composition and screenshots are real; timed commits are covered by
      // the independent wheel interaction suites at their original budget.
      await page.clock.install()
      await page.goto(url)
      await page.evaluate(async () => {
        const { DatePicker } = await import('./dist/index.js')
        const host = document.createElement('div')
        host.style.cssText = 'width:360px;margin:12px'
        document.body.replaceChildren(host)
        window.keys = []
        host.addEventListener('keydown', event => keys.push({ key: event.key, trusted: event.isTrusted }), { capture: true })
        window.picker = new DatePicker(host, { inline: true, value: new Date(2026, 6, 25), locale: 'en-US' })
      })
      const wheel = page.getByRole('listbox', { name: 'Day' })
      await wheel.focus()
      const now = await page.evaluate(() => Date.now())
      await page.clock.pauseAt(now + 10000)
      await page.keyboard.press('1')
      const state = await wheel.evaluate(element => {
        const option = document.getElementById(element.getAttribute('aria-activedescendant'))
        if (!option?.classList.contains('is-input-preview')) return null
        const rect = option.getBoundingClientRect()
        return { clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          text: option.textContent, role: option.getAttribute('role'), selected: option.getAttribute('aria-selected'),
          model: picker.value.getDate(), focus: element.matches(':focus-visible'), trusted: keys.at(-1)?.trusted }
      })
      assert.ok(state, 'actual active input preview in ' + forcedColors)
      assert.equal(state.model, 25)
      assert.equal(state.trusted, true)
      const shot = await page.screenshot({ clip: state.clip })
      assert.equal(await wheel.evaluate(element => element.classList.contains('is-typing')), true)
      const { width } = await glyphMetrics(page, shot)
      results[forcedColors] = { ...state, width }
      await page.keyboard.press('Enter')
      assert.equal(await page.evaluate(() => picker.value.getDate()), 1)
      await page.clock.resume()
      await page.close()
    }
    const normal = results.none, forced = results.active
    assert.deepEqual({ ...forced, width: normal.width }, normal, 'geometry, native option text/role/selection, focus and model remain unchanged')
    assert.ok(Math.abs(forced.width - normal.width) <= 3,
      `forced colors must show same single-digit glyph width; normal=${normal.width}px forced=${forced.width}px`)
  } finally { await browser.close() }
})

test('forced-color selected labels remain actual readable glyphs instead of solid text backplates', chromiumOnly, async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    for (const colorScheme of ['light', 'dark']) {
      const page = await browser.newPage({ forcedColors: 'active', colorScheme, timezoneId: 'UTC', deviceScaleFactor: 3,
        viewport: { width: 900, height: 700 }, reducedMotion: 'reduce' })
      await page.goto(url)
      await page.evaluate(async () => {
        const { CalendarDatePicker, createPeriodPicker } = await import('./dist/index.js')
        document.body.replaceChildren()
        const outer = document.createElement('div')
        outer.style.cssText = 'display:flex;gap:12px;padding:12px'
        document.body.append(outer)
        const host = id => {
          const element = document.createElement('div')
          element.id = id
          element.style.width = '350px'
          outer.append(element)
          return element
        }
        const calendar = new CalendarDatePicker(host('calendar'), { inline: true, mode: 'range', locale: 'en-US',
          value: { start: new Date(2026, 6, 14), end: new Date(2026, 6, 18) } })
        const period = createPeriodPicker(host('period'), { view: 'calendar', precision: 'month', value: '2026-07', locale: 'en-US' })
        window.pickers = { calendar, period }
      })
      const interior = page.locator('#calendar .sdp-calendar__day:not(.is-outside)').filter({ hasText: /^16$/ })
      const endpoint = page.locator('#calendar .sdp-calendar__day:not(.is-outside)').filter({ hasText: /^14$/ })
      const july = page.locator('#period .sdp-period__cell').filter({ hasText: /^July$/ })
      const selected = {
        interior: await glyphMetrics(page, await interior.screenshot()),
        endpoint: await glyphMetrics(page, await endpoint.screenshot()),
        period: await glyphMetrics(page, await july.screenshot()),
      }
      await page.evaluate(() => {
        pickers.calendar.setValue({ start: new Date(2026, 6, 20), end: new Date(2026, 6, 23) })
        pickers.period.setValue('2026-08')
      })
      const plain = { interior: await glyphMetrics(page, await interior.screenshot()), period: await glyphMetrics(page, await july.screenshot()) }
      for (const key of ['interior', 'period']) {
        assert.ok(Math.abs(selected[key].density - plain[key].density) < .15,
          colorScheme + ' ' + key + ' selected text retains glyph shape: ' + JSON.stringify({ selected: selected[key], plain: plain[key] }))
        assert.ok(Math.abs(selected[key].width - plain[key].width) <= 3,
          colorScheme + ' ' + key + ' selected text retains glyph width')
      }
      assert.ok(selected.endpoint.density < .8, colorScheme + ' endpoint is actual text, not a solid block')
      await page.close()
    }
  } finally { await browser.close() }
})
