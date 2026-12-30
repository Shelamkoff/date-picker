import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { expect } from '@playwright/test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function openPage(timezoneId) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId, reducedMotion: 'reduce' })
  const fixture = new URL('./calendar-unrepresentable-labels.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="./src/style.css"><body><div id="host" style="width:650px"></div></body>' }))
  await page.goto(fixture)
  return page
}

async function mountApia(page, locale, months, showOutsideDays) {
  await page.evaluate(async ({ locale, months, showOutsideDays }) => {
    window.fixture?.picker.destroy(); window.fixture?.release()
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.querySelector('#host')
    host.style.width = months === 2 ? '650px' : '340px'
    const changes = [], events = []
    const printable = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    const notify = (date, reason) => changes.push([printable(date), reason])
    const listen = event => events.push([printable(event.detail.value), event.detail.reason])
    host.addEventListener('date-picker-change', listen)
    const picker = new CalendarDatePicker(host, {
      inline: true, months, locale, showOutsideDays, value: new Date(2011, 11, 29, 12),
      minDate: new Date(2011, 11, 27), maxDate: new Date(2012, 0, 15),
      disabledDate: day => day.getFullYear() === 2011 && day.getMonth() === 11 && day.getDate() === 28,
      onChange: notify,
    })
    window.fixture = { picker, host, changes, events, printable, civilDayNumber,
      release: () => host.removeEventListener('date-picker-change', listen) }
  }, { locale, months, showOutsideDays })
  await page.waitForFunction(count => [...document.querySelectorAll('.sdp-calendar__grid')].filter(grid => grid.getClientRects().length).length === count, months)
}

async function dayInfo(page, locale, day) {
  return page.evaluate(({ locale, day }) => {
    const { picker, civilDayNumber } = fixture
    const ordinal = civilDayNumber(2011, 12, day)
    const model = picker.snapshot.days.find(item => item.year === 2011 && item.month === 12 && item.day === day)
    const expected = new Intl.DateTimeFormat(locale, { calendar: 'gregory', timeZone: 'UTC', dateStyle: 'full' })
      .format(new Date(Date.UTC(2011, 11, day)))
    return { ordinal, expected, available: model.date !== null, disabled: model.disabled }
  }, { locale, day })
}

const dayButton = (page, ordinal) => page.locator(`#host button[data-day-ordinal="${ordinal}"]:not([aria-hidden="true"])`)

for (const locale of ['en-US', 'th-TH', 'ar-EG', 'fa-IR']) {
  test(`visible skipped and other disabled civil days keep complete Gregorian accessible names (${locale})`, async () => {
    const page = await openPage('Pacific/Apia')
    try {
      for (const months of [1, 2]) for (const showOutsideDays of [false, true]) {
        await mountApia(page, locale, months, showOutsideDays)
        for (const day of [26, 28, 29, 30, 31]) {
          const info = await dayInfo(page, locale, day)
          const button = dayButton(page, info.ordinal)
          assert.equal(await button.count(), 1, 'one represented visible day')
          assert.equal(info.available, day !== 30, 'only the historically skipped day is unrepresentable')
          assert.equal(info.disabled, [26, 28, 30].includes(day), 'bounds/predicate/skipped day availability')
          await expect(button).toHaveAccessibleName(info.expected)
          assert.equal(await button.isDisabled(), info.disabled)
        }
        const skipped = await dayInfo(page, locale, 30)
        const skippedButton = dayButton(page, skipped.ordinal)
        const box = await skippedButton.boundingBox()
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        assert.deepEqual(await page.evaluate(() => ({
          value: fixture.printable(fixture.picker.value), changes: fixture.changes, events: fixture.events,
        })), { value: [2011, 12, 29], changes: [], events: [] })
        const before = await dayInfo(page, locale, 29)
        const after = await dayInfo(page, locale, 31)
        await dayButton(page, before.ordinal).focus()
        const direction = await skippedButton.evaluate(button => getComputedStyle(button.closest('.sdp-calendar__grid')).direction)
        await page.keyboard.press(direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight')
        assert.equal(await dayButton(page, after.ordinal).evaluate(button => document.activeElement === button), true, 'keyboard skips unavailable day')
        await page.keyboard.press('Enter')
        assert.deepEqual(await page.evaluate(() => ({
          value: fixture.printable(fixture.picker.value), changes: fixture.changes, events: fixture.events,
        })), { value: [2011, 12, 31], changes: [[[2011, 12, 31], 'select']], events: [[[2011, 12, 31], 'select']] })
        if (!showOutsideDays) {
          const blank = await page.evaluate(() => [...fixture.host.querySelectorAll('[role="gridcell"]')].filter(cell => !cell.firstElementChild)
            .map(cell => [cell.hasAttribute('aria-label'), cell.hasAttribute('aria-selected')]))
          assert.ok(blank.length > 0)
          assert.ok(blank.every(([label, selection]) => !label && !selection))
        }
        if (months === 2) {
          await page.evaluate(() => { fixture.host.style.width = '280px' })
          await page.waitForFunction(() => [...fixture.host.querySelectorAll('.sdp-calendar__grid')].filter(grid => grid.getClientRects().length).length === 1)
          await expect(skippedButton).toHaveAccessibleName(skipped.expected)
          assert.equal(await skippedButton.isDisabled(), true)
          await page.evaluate(() => { fixture.host.style.width = '650px' })
          await page.waitForFunction(() => [...fixture.host.querySelectorAll('.sdp-calendar__grid')].filter(grid => grid.getClientRects().length).length === 2)
          await expect(skippedButton).toHaveAccessibleName(skipped.expected)
        }
      }
    } finally { await page.close() }
  })
}

test('disabled nominal days beyond the Date limit retain a full civil-date fallback', async () => {
  const page = await openPage('UTC')
  try {
    for (const time of [-8640000000000000, 8640000000000000]) {
      const result = await page.evaluate(async time => {
        window.fixture?.picker.destroy(); window.fixture?.release?.()
        const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
        const host = document.querySelector('#host'); host.style.width = '340px'
        const changes = []
        const picker = new CalendarDatePicker(host, { locale: 'en-US', inline: true, value: new Date(time),
          showOutsideDays: true, onChange: (_, reason) => changes.push(reason) })
        window.fixture = { picker, changes }
        const missing = picker.snapshot.days.filter(day => !day.outside && day.date === null)
        const day = time < 0 ? missing.at(-1) : missing[0]
        const nominal = new Date(0)
        nominal.setUTCFullYear(day.year, day.month - 1, day.day)
        const year = time < 0 ? -271821 : 275760
        const month = time < 0 ? 4 : 9
        const number = time < 0 ? 19 : 14
        return { missing: missing.length, ordinal: civilDayNumber(day.year, day.month, day.day),
          civil: [day.year, day.month, day.day], expected: `${year}-${String(month).padStart(2, '0')}-${number}`,
          invalidCarrier: !Number.isFinite(nominal.getTime()) }
      }, time)
      assert.ok(result.missing > 0 && result.invalidCarrier)
      assert.deepEqual(result.civil, time < 0 ? [-271821, 4, 19] : [275760, 9, 14])
      const button = dayButton(page, result.ordinal)
      assert.equal(await button.isDisabled(), true)
      await expect(button).toHaveAccessibleName(result.expected)
      const box = await button.boundingBox()
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      assert.deepEqual(await page.evaluate(() => [fixture.picker.value.getTime(), fixture.changes]), [time, []])
    }
  } finally { await page.close() }
})
