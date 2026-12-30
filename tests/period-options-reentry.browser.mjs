import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

for (const view of ['calendar', 'wheel']) {
  test(`newer successful structural period mutations own model, DOM and callbacks (${view})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 900, height: 700 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const location = new URL('period-options-reentry.html', url).href
    await page.route(location, route => route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width: 350px"></div>' }))
    try {
      const expected = {
        setValue: ['2026-10', 'initial', '2026-11', 'old'],
        bounds: ['2027-10', 'inner', '2027-11', 'new'],
        precision: ['2027', 'inner', '2028', 'new'],
        destroy: ['2026-07', 'initial', null, 'old'],
        failedValue: ['2026-08', 'outer', '2026-09', 'outer'],
        failedOptions: ['2026-08', 'outer', '2026-09', 'outer'],
        throwAfterNested: ['2026-10', 'initial', '2026-11', 'old'],
        plain: ['2026-08', 'outer', '2026-09', 'outer'],
      }
      const receipts = []
      for (const [mode, [value, label, selection, owner]] of Object.entries(expected)) {
        await page.goto(location)
        const result = await page.evaluate(async ({ view, mode }) => {
          const { createPeriodPicker } = await import('./dist/index.js')
          const host = document.querySelector('#mount')
          const notifications = []
          const callbacks = owner => ({
            onChange: (value, reason) => notifications.push(['callback', owner, value, reason]),
            onSelect: value => notifications.push(['select', owner, value]),
          })
          const picker = createPeriodPicker(host, { view, precision: 'month', min: '2026-01', max: '2027-12',
            value: '2026-07', locale: 'en-US', pickerLabel: 'initial', ...callbacks('old') })
          host.addEventListener('date-picker-change', ({ detail }) => notifications.push(['event', detail.value, detail.reason]))
          const marker = new Error('host accessor failed')
          let reads = 0, receiver = false, callbackReads = 0, nestedError = null, error = null
          const inherited = {
            get value() {
              reads++
              receiver = this === patch
              if (mode === 'setValue') picker.setValue('2026-10')
              if (mode === 'bounds') picker.update({ min: '2027-09', max: '2027-12', value: '2027-10',
                locale: 'ru-RU', pickerLabel: 'inner', ...callbacks('new') })
              if (mode === 'precision') picker.update({ precision: 'year', min: '2025', max: '2029',
                value: '2027', pickerLabel: 'inner', ...callbacks('new') })
              if (mode === 'destroy') picker.destroy()
              if (mode === 'failedValue' || mode === 'failedOptions') {
                try {
                  if (mode === 'failedValue') picker.setValue('2028-01')
                  else picker.update({ min: '2027-09', value: '2026-12' })
                } catch (caught) { nestedError = caught.name }
              }
              if (mode === 'throwAfterNested') {
                picker.setValue('2026-10')
                throw marker
              }
              return '2026-08'
            },
          }
          const patch = Object.assign(Object.create(inherited), { pickerLabel: 'outer', onSelect: callbacks('outer').onSelect })
          Object.defineProperty(patch, 'onChange', { get() {
            callbackReads++
            return callbacks('outer').onChange
          } })
          try {
            picker.update(mode === 'plain' ? { value: '2026-08', pickerLabel: 'outer', ...callbacks('outer') } : patch)
          } catch (caught) { error = caught === marker ? 'marker' : String(caught) }
          let rejected = null
          if (mode === 'bounds') {
            try { picker.setValue('2027-08'); rejected = false }
            catch (caught) { rejected = caught instanceof RangeError }
          }
          const current = () => {
            const grid = view === 'calendar'
            const selected = [...host.querySelectorAll(grid ? '[aria-pressed="true"]' : '[aria-selected="true"]')].map(e => ({
              value: e.value ?? '', text: e.textContent,
              wheel: e.closest('[role="listbox"]')?.getAttribute('aria-label') ?? null,
            }))
            return { value: picker.value, label: (grid ? picker.element : picker.element.querySelector('.sdp-datepicker__popover')).getAttribute('aria-label'),
              selected, children: host.children.length, notifications: [...notifications] }
          }
          window.periodOptions = { picker, current }
          return { ...current(), reads, receiver, callbackReads, nestedError, rejected, error }
        }, { view, mode })
        const detail = `${view} ${mode}: ${JSON.stringify(result)}`
        receipts.push({ mode, ...result })
        // All cases are collected before the final aggregate oracle, so the
        // original implementation reports every independent stale mutation.
        if (result.value === value && result.label === label && result.error === (mode === 'throwAfterNested' ? 'marker' : null)
          && mode !== 'destroy' && result.children === 1) {
          if (view === 'calendar') {
            await page.locator(`#mount button[value="${selection}"]`).click()
          } else {
            const wheel = page.locator(`#mount [role="listbox"][aria-label="${value.length === 4 ? 'Year' : 'Month'}"]`)
            await wheel.focus()
            await page.keyboard.press('ArrowDown')
          }
          const selected = await page.evaluate(() => window.periodOptions.current())
          assert.equal(selected.value, selection, detail)
          const changes = [['callback', owner, selection, 'select'], ['select', owner, selection], ['event', selection, 'select']]
          // Both public notifications belong to the owning configuration;
          // the calendar and wheel have historically ordered select/event differently.
          assert.deepEqual(selected.notifications, view === 'calendar'
            ? [changes[0], changes[2], changes[1]] : changes, detail)
        }
        await page.evaluate(() => window.periodOptions.picker.destroy())
      }
      for (const result of receipts) {
        const { mode } = result
        const [value, label] = expected[mode]
        const detail = `${view} ${mode}: ${JSON.stringify(result)}`
        assert.equal(result.value, value, detail)
        assert.equal(result.label, label, detail)
        assert.equal(result.children, mode === 'destroy' ? 0 : 1, detail)
        assert.equal(result.error, mode === 'throwAfterNested' ? 'marker' : null, detail)
        assert.equal(result.reads, mode === 'plain' ? 0 : 1, detail)
        assert.equal(result.receiver, mode !== 'plain', detail)
        assert.equal(result.callbackReads, mode === 'plain' || mode === 'throwAfterNested' ? 0 : 1, detail)
        assert.equal(result.nestedError, mode.startsWith('failed') ? 'RangeError' : null, detail)
        assert.equal(result.rejected, mode === 'bounds' ? true : null, detail)
        assert.deepEqual(result.notifications, [], detail)
        if (mode === 'destroy') assert.deepEqual(result.selected, [], detail)
        else if (view === 'calendar') assert.deepEqual(result.selected.map(item => item.value), [value], detail)
        else {
          const year = result.selected.find(item => item.wheel === 'Year')
          assert.equal(year?.text, value.slice(0, 4), detail)
          const month = result.selected.find(item => item.wheel === 'Month')
          if (value.length === 4) assert.equal(month, undefined, detail)
          else {
            const locale = mode === 'bounds' ? 'ru-RU' : 'en-US'
            const raw = new Intl.DateTimeFormat(locale, { calendar: 'gregory', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, Number(value.slice(5)) - 1, 1, 12)))
            const expectedMonth = raw.replace(/\.$/, '')
            assert.equal(month?.text, expectedMonth.charAt(0).toLocaleUpperCase(locale) + expectedMonth.slice(1), detail)
          }
        }
      }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}
