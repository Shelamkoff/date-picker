import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const cases = [
  { family: 'wheel', action: 'clear', next: null, reason: 'clear' },
  { family: 'wheel', action: 'now', next: '2026-07-20', reason: 'now' },
  { family: 'calendar', action: 'clear', next: null, reason: 'clear' },
  { family: 'calendar', action: 'today', next: '2026-07-20', reason: 'today' },
  { family: 'period', action: 'clear', next: null, reason: 'clear' },
]

for (const item of cases) for (const activation of ['pointer', 'Enter', 'Space']) {
  test(`${item.family} ${item.action} respects a capture-canceled ${activation} action click`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1000, height: 900 }, reducedMotion: 'reduce' })
    try {
      await page.goto(url)
      await page.evaluate(({ family, action }) => import('./dist/index.js').then(({ DatePicker, CalendarDatePicker, createPeriodPicker }) => {
        const host = document.createElement('div')
        host.id = 'action-fixture'
        host.style.cssText = 'position:fixed;top:40px;left:40px;width:340px;z-index:100'
        document.body.append(host)
        const format = value => value instanceof Date ? value.toISOString().slice(0, 10) : value
        const changes = [], events = [], clicks = []
        const initial = new Date(2026, 6, 14)
        const options = { value: initial, inline: true, clearable: true, clearLabel: 'Audit clear',
          now: () => new Date(2026, 6, 20, 12), onChange: (value, reason) => changes.push([format(value), reason]) }
        const picker = family === 'wheel' ? new DatePicker(host, { ...options, showNow: true, nowLabel: 'Audit now' })
          : family === 'calendar' ? new CalendarDatePicker(host, { ...options, showToday: true, todayLabel: 'Audit today' })
            : createPeriodPicker(host, { value: '2026-07', clearable: true, clearLabel: 'Audit clear', onChange: options.onChange })
        const label = action === 'clear' ? 'Audit clear' : action === 'now' ? 'Audit now' : 'Audit today'
        const target = [...host.querySelectorAll('button')].find(button => !button.hidden && button.getClientRects().length && (button.getAttribute('aria-label') === label || button.textContent.trim() === label))
        target.setAttribute('data-audit-target', 'true')
        let cancel = true
        host.addEventListener('click', event => { if (cancel && event.target instanceof Node && target.contains(event.target)) event.preventDefault() }, true)
        host.addEventListener('click', event => clicks.push([event.isTrusted, event.defaultPrevented]))
        host.addEventListener('date-picker-change', ({ detail }) => events.push([format(detail.value), detail.reason]))
        window.actionFixture = { allow: () => { cancel = false }, read: () => ({ value: format(picker.value), changes, events, clicks }) }
      }), item)
      const target = page.locator('#action-fixture [data-audit-target=true]')
      const activate = async () => {
        if (activation === 'pointer') await target.click()
        else { await target.focus(); await page.keyboard.press(activation) }
      }
      const initial = item.family === 'period' ? '2026-07' : '2026-07-14'
      await activate()
      assert.deepEqual(await page.evaluate(() => actionFixture.read()), { value: initial, changes: [], events: [], clicks: [[true, true]] })
      await page.evaluate(() => actionFixture.allow())
      await activate()
      assert.deepEqual(await page.evaluate(() => actionFixture.read()), { value: item.next, changes: [[item.next, item.reason]], events: [[item.next, item.reason]], clicks: [[true, true], [true, false]] })
    } finally { await page.close() }
  })
}
