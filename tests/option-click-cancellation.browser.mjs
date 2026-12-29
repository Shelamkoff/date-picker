import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const families = [
  { view: 'calendar-day', initial: '2026-07-14T00:00:00.000Z', selected: '2026-07-16T00:00:00.000Z' },
  { view: 'wheel-day', initial: '2026-07-14T00:00:00.000Z', selected: '2026-07-15T00:00:00.000Z', keyboard: '2026-07-16T00:00:00.000Z', wheel: 'Day' },
  { view: 'wheel-time', initial: '09:30', selected: '09:31', keyboard: '09:32', wheel: 'Minutes' },
  { view: 'wheel-period', initial: '2026-07', selected: '2026-08', keyboard: '2026-09', wheel: 'Month', period: true },
  { view: 'period-month', initial: '2026-07', selected: '2026-08', period: true, button: true },
  { view: 'period-year', initial: '2026', selected: '2027', period: true, button: true },
  { view: 'calendar-jump', initial: '2026-07-14T00:00:00.000Z', navigation: true, button: true },
]

async function mount(page, view) {
  await page.goto(url)
  await page.evaluate(async view => {
    const { CalendarDatePicker, DatePicker, TimePicker, createPeriodPicker } = await import('./dist/index.js')
    const area = document.createElement('section')
    area.id = 'option-click-fixture'
    area.style.width = '360px'
    const host = area.appendChild(document.createElement('div'))
    document.body.prepend(area)
    const changes = [], events = [], selects = [], clicks = []
    const text = value => value instanceof Date ? value.toISOString() : value
    const onChange = (value, reason) => changes.push([text(value), reason])
    const onSelect = value => selects.push(value)
    host.addEventListener('date-picker-change', event => events.push([text(event.detail.value), event.detail.reason]))
    let picker, selector
    switch (view) {
      case 'calendar-day':
        picker = new CalendarDatePicker(host, { inline: true, value: new Date(2026, 6, 14), onChange })
        selector = '.sdp-calendar__day:not(.is-outside)'
        break
      case 'wheel-day':
        picker = new DatePicker(host, { inline: true, value: new Date(2026, 6, 14), onChange })
        selector = '[aria-label="Day"] [data-value="15"]'
        break
      case 'wheel-time':
        picker = new TimePicker(host, { inline: true, value: '09:30', onChange })
        selector = '[aria-label="Minutes"] [data-value="31"]'
        break
      case 'wheel-period':
        picker = createPeriodPicker(host, { view: 'wheel', value: '2026-07', onChange, onSelect })
        selector = '[aria-label="Month"] [data-value="8"]'
        break
      case 'period-month':
        picker = createPeriodPicker(host, { value: '2026-07', onChange, onSelect })
        selector = 'button[value="2026-08"]'
        break
      case 'period-year':
        picker = createPeriodPicker(host, { value: '2026', precision: 'year', onChange, onSelect })
        selector = 'button[value="2027"]'
        break
      case 'calendar-jump':
        picker = new CalendarDatePicker(host, { inline: true, value: new Date(2026, 6, 14), monthYearNavigation: true, onChange })
        host.querySelector('.sdp-calendar__caption').click()
        selector = 'button[value="2026-08"]'
        break
    }
    const option = view === 'calendar-day'
      ? [...host.querySelectorAll(selector)].find(button => button.textContent === '16')
      : host.querySelector(selector)
    option.dataset.auditTarget = 'true'
    // Cancel only the next actual click, not pointerdown, keydown or the
    // normal focus/scroll operations leading to it.
    const cancelNextClick = () => area.addEventListener('click', event => event.preventDefault(), { once: true, capture: true })
    area.addEventListener('click', event => clicks.push({ trusted: event.isTrusted, canceled: event.defaultPrevented }))
    window.optionClickFixture = {
      picker, cancelNextClick, read: () => ({
        value: text(picker.value), month: view === 'calendar-jump' ? picker.snapshot.month : null,
        periodOpen: Boolean(host.querySelector('.sdp-calendar__jump:not([hidden]) .sdp-period')),
        selected: [...host.querySelectorAll('[aria-selected="true"], [aria-pressed="true"]')]
          .map(element => element.dataset.value ?? element.value ?? element.textContent),
        changes: [...changes], events: [...events], selects: [...selects], clicks: [...clicks],
      }),
    }
  }, view)
  // Let the initial wheel centering/layout complete before real activation.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  return page.locator('#option-click-fixture [data-audit-target="true"]')
}

for (const family of families) {
  for (const activation of family.button ? ['pointer', 'Enter', 'Space'] : ['pointer']) {
    test(`${family.view} respects a capture-canceled ${activation} option click`, async () => {
      const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1000, height: 800 }, reducedMotion: 'reduce' })
      try {
        const option = await mount(page, family.view)
        const read = () => page.evaluate(() => optionClickFixture.read())
        const activate = async () => {
          if (activation === 'pointer') await option.click()
          else { await option.focus(); await page.keyboard.press(activation) }
        }
        // In the keyboard case, focus itself belongs to the host/browser.
        // Observe the state after focusing, before canceling the activation.
        if (activation !== 'pointer') await option.focus()
        const initial = await read()
        assert.equal(initial.value, family.initial)
        assert.deepEqual(initial.changes, [])
        assert.deepEqual(initial.events, [])
        assert.deepEqual(initial.selects, [])
        if (family.navigation) {
          assert.equal(initial.month, 7)
          assert.equal(initial.periodOpen, true)
        }
        await page.evaluate(() => optionClickFixture.cancelNextClick())
        await activate()
        assert.deepEqual(await read(), { ...initial, clicks: [{ trusted: true, canceled: true }] })
        await activate()
        const selected = await read()
        assert.deepEqual(selected.clicks, [{ trusted: true, canceled: true }, { trusted: true, canceled: false }])
        if (family.navigation) {
          assert.equal(selected.month, 8)
          assert.equal(selected.periodOpen, false)
          assert.equal(selected.value, family.initial)
          assert.deepEqual(selected.changes, [])
          assert.deepEqual(selected.events, [])
          assert.deepEqual(selected.selects, [])
        } else {
          assert.equal(selected.value, family.selected)
          assert.notDeepEqual(selected.selected, initial.selected)
          assert.deepEqual(selected.changes, [[family.selected, 'select']])
          assert.deepEqual(selected.events, [[family.selected, 'select']])
          assert.deepEqual(selected.selects, family.period ? [family.selected] : [])
        }
        if (family.wheel) {
          await page.locator(`#option-click-fixture [role="listbox"][aria-label="${family.wheel}"]`).focus()
          await page.keyboard.press('ArrowDown')
          const next = await read()
          assert.equal(next.value, family.keyboard)
          assert.deepEqual(next.changes, [[family.selected, 'select'], [family.keyboard, 'select']])
          assert.deepEqual(next.events, next.changes)
          assert.deepEqual(next.selects, family.period ? [family.selected, family.keyboard] : [])
        }
      } finally {
        await page.evaluate(() => window.optionClickFixture?.picker.destroy())
        await page.close()
      }
    })
  }
}
