import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('two-month calendar collapsed to one month keeps visible outside days selectable', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.id = 'responsive-calendar'
      host.style.cssText = 'position:fixed;top:20px;left:40px;width:620px;z-index:100'
      document.body.append(host)
      window.events = []
      const picker = new CalendarDatePicker(host, { value: new Date(2026, 6, 14), inline: true, months: 2, showOutsideDays: true,
        onChange(value, reason) { events.push([value.toISOString().slice(0, 10), reason]) } })
      window.picker = picker
      const ordinal = civilDayNumber(2026, 8, 1)
      const second = host.querySelector('.sdp-calendar__grid--next')
      const first = host.querySelector('.sdp-calendar__grid:not(.sdp-calendar__grid--next)')
      const day = grid => grid.querySelector('[data-day-ordinal="' + ordinal + '"]')
      day(first).setAttribute('data-audit-target', 'true')
      window.readResponsive = () => ({
        secondVisible: second.getClientRects().length > 0,
        outsideEnabled: !day(first).disabled,
        outsideHidden: day(first).getAttribute('aria-hidden') === 'true',
        interiorEnabled: !day(second).disabled,
      })
    })
    await page.waitForFunction(() => readResponsive().secondVisible)
    assert.deepEqual(await page.evaluate(() => readResponsive()), { secondVisible: true, outsideEnabled: false, outsideHidden: true, interiorEnabled: true })
    await page.locator('#responsive-calendar').evaluate(host => { host.style.width = '280px' })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.deepEqual(await page.evaluate(() => readResponsive()), { secondVisible: false, outsideEnabled: true, outsideHidden: false, interiorEnabled: true })
    await page.locator('#responsive-calendar [data-audit-target=true]').click()
    assert.deepEqual(await page.evaluate(() => ({ value: picker.value.toISOString().slice(0, 10), events })), { value: '2026-08-01', events: [['2026-08-01', 'select']] })
    assert.deepEqual(await page.evaluate(() => {
      const focused = document.activeElement
      return { text: focused.textContent, selected: focused.closest('[role=gridcell]')?.getAttribute('aria-selected'),
        hidden: focused.getAttribute('aria-hidden'), tab: focused.tabIndex }
    }), { text: '1', selected: 'true', hidden: null, tab: 0 })
    await page.keyboard.press('ArrowRight')
    assert.deepEqual(await page.evaluate(() => ({
      text: document.activeElement.textContent, value: picker.value.toISOString().slice(0, 10)
    })), { text: '2', value: '2026-08-01' })
    await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(() => ({
      value: picker.value.toISOString().slice(0, 10), events,
      selected: document.activeElement.closest('[role=gridcell]')?.getAttribute('aria-selected')
    })), { value: '2026-08-02', events: [['2026-08-01', 'select'], ['2026-08-02', 'select']], selected: 'true' })
  } finally { await browser.close() }
})

test('responsive outside-day availability preserves bounds, predicates, hidden-day option and range selection', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.id = 'responsive-calendar-constraints'
      host.style.cssText = 'position:fixed;top:20px;left:40px;width:620px;z-index:100'
      document.body.append(host)
      const changes = []
      const start = new Date(2026, 6, 31)
      const picker = new CalendarDatePicker(host, { mode: 'range', value: { start, end: null }, inline: true, months: 2,
        showOutsideDays: true, fixedWeeks: true, minDate: new Date(2026, 6, 1), maxDate: new Date(2026, 7, 4),
        disabledDate: date => date.getMonth() === 7 && date.getDate() === 2,
        onChange(value) { changes.push([value.start?.toISOString().slice(0, 10), value.end?.toISOString().slice(0, 10)]) } })
      window.rangePicker = picker
      window.rangeChanges = changes
      const first = () => host.querySelector('.sdp-calendar__grid:not(.sdp-calendar__grid--next)')
      const day = (month, day) => first().querySelector('[data-day-ordinal="' + civilDayNumber(2026, month, day) + '"]')
      const state = () => [day(6, 30), day(8, 1), day(8, 2), day(8, 5)].map(button => button ? [button.disabled, button.getAttribute('aria-hidden')] : null)
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await settle()
      const wide = state()
      host.style.width = '280px'; await settle()
      const narrow = state()
      picker.update({ showOutsideDays: false })
      const hidden = state()
      picker.update({ showOutsideDays: true })
      const restored = state()
      host.style.width = '620px'; await settle()
      const grown = state()
      host.style.width = '280px'; await settle()
      day(8, 1).setAttribute('data-range-target', 'true')
      return { wide, narrow, hidden, restored, grown, changes }
    })
    const wide = Array.from({ length: 4 }, () => [true, 'true'])
    const narrow = [[true, null], [false, null], [true, null], [true, null]]
    assert.deepEqual(result, { wide, narrow, hidden: [null, null, null, null], restored: narrow, grown: wide, changes: [] })
    await page.locator('#responsive-calendar-constraints [data-range-target=true]').click()
    assert.deepEqual(await page.evaluate(() => ({
      value: [rangePicker.value.start?.toISOString().slice(0, 10), rangePicker.value.end?.toISOString().slice(0, 10)], changes: rangeChanges
    })), { value: ['2026-07-31', '2026-08-01'], changes: [['2026-07-31', '2026-08-01']] })
  } finally { await browser.close() }
})

test('focus follows the same day across responsive duplication and preserves an explicit host focus transfer', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.id = 'responsive-calendar-focus'
      host.style.cssText = 'position:fixed;top:20px;left:40px;width:620px;z-index:100'
      const external = document.createElement('button')
      external.id = 'responsive-external-focus'
      external.textContent = 'Outside'
      document.body.append(host, external)
      window.focusPicker = new CalendarDatePicker(host, { value: new Date(2026, 6, 31), inline: true, months: 2, showOutsideDays: true })
      const selector = '[data-day-ordinal="' + civilDayNumber(2026, 8, 1) + '"]'
      const day = next => host.querySelector((next ? '.sdp-calendar__grid--next' : '.sdp-calendar__grid:not(.sdp-calendar__grid--next)') + ' ' + selector)
      const second = host.querySelector('.sdp-calendar__grid--next')
      window.focusState = () => ({
        visible: second.getClientRects().length > 0,
        focused: document.activeElement === day(true) ? 'second' : document.activeElement === day(false) ? 'first' : document.activeElement === external ? 'outside' : 'other',
        tabs: [...host.querySelectorAll('[data-day-ordinal][tabindex="0"]')].filter(button => !button.disabled && button.getClientRects().length).length,
      })
      window.redirectOnBlur = () => day(false).addEventListener('blur', () => external.focus(), { once: true })
      day(true).focus()
    })
    const resize = async width => {
      await page.locator('#responsive-calendar-focus').evaluate((host, width) => { host.style.width = width + 'px' }, width)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      // Allow the existing deferred focus repair to settle.
      await page.waitForTimeout(20)
    }
    await resize(280)
    assert.deepEqual(await page.evaluate(() => focusState()), { visible: false, focused: 'first', tabs: 1 })
    await resize(620)
    assert.deepEqual(await page.evaluate(() => focusState()), { visible: true, focused: 'second', tabs: 1 })
    await resize(280)
    assert.deepEqual(await page.evaluate(() => focusState()), { visible: false, focused: 'first', tabs: 1 })
    await page.evaluate(() => redirectOnBlur())
    await resize(620)
    assert.deepEqual(await page.evaluate(() => focusState()), { visible: true, focused: 'outside', tabs: 1 })
  } finally { await browser.close() }
})
