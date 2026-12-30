import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const families = {
  date: { label: 'Month', key: 'j', selected: '7', value: '2026-07-25T00:00:00.000Z' },
  time: { label: 'Minutes', key: '1', selected: '1', value: '09:01' },
  period: { label: 'Month', key: 'j', selected: '7', value: '2026-07' },
}

async function openPage(page) {
  const fixture = new URL('./empty-wheel-disabled-pending.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="./src/style.css"><fieldset id="fieldset"><legend id="legend">Legend</legend><div id="host"></div></fieldset><button id="after">After</button>' }))
  await page.clock.install({ time: new Date('2026-07-25T09:01:00Z') })
  await page.clock.pauseAt(new Date('2026-07-25T09:02:00Z'))
  await page.goto(fixture)
}

for (const family of Object.keys(families)) {
  test(`${family} editable same-draft confirmation respects effective disabled and readonly at actual commit time`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await openPage(page)
      for (const [mode, completion] of [['disabled', 'Tab'], ['fieldset', 'blur'], ['fieldset', 'timer'], ['readonly', 'Tab'], ['readonly', 'timer'], ['legend', 'Tab']]) {
        await page.evaluate(async ({ family, mode }) => {
          window.fixture?.field.destroy(); window.fixture?.release()
          const { createDatePickerInput } = await import('./dist/index.js')
          const fieldset = document.querySelector('#fieldset'), host = document.querySelector('#host')
          fieldset.disabled = false
          ;(mode === 'legend' ? document.querySelector('#legend') : fieldset).append(host)
          const changes = [], events = []
          const printable = value => value instanceof Date ? value.toISOString() : value
          const eventListener = event => events.push([printable(event.detail.value), event.detail.reason])
          host.addEventListener('date-picker-change', eventListener)
          const field = createDatePickerInput(host, { view: family === 'date' ? 'wheel' : family, value: null,
            options: family === 'date' ? { inline: true, locale: 'fr-FR', monthDisplay: 'long', now: () => new Date(2026, 6, 25) }
              : family === 'time' ? { inline: true, now: () => new Date(2026, 6, 25, 9, 1), minTime: '09:00', maxTime: '09:59' }
              : { inline: true, view: 'wheel', locale: 'fr-FR', min: '2026-01', max: '2026-12' },
            onChange: (value, reason) => changes.push([printable(value), reason]) })
          window.fixture = { field, changes, events, printable, release: () => host.removeEventListener('date-picker-change', eventListener) }
        }, { family, mode })
        const wheel = page.getByRole('listbox', { name: families[family].label, exact: true })
        await wheel.focus(); await page.keyboard.press(families[family].key); await page.clock.runFor(35)
        assert.equal(await wheel.getAttribute('data-input'), families[family].key)
        assert.equal(await wheel.locator('[aria-selected=true]').getAttribute('data-value'), families[family].selected)
        assert.equal(await page.evaluate(() => fixture.field.value), null)
        const effective = await page.evaluate(mode => {
          if (mode === 'disabled') fixture.field.input.disabled = true
          else if (mode === 'readonly') fixture.field.input.readOnly = true
          else document.querySelector('#fieldset').disabled = true
          return { disabled: fixture.field.input.matches(':disabled'), readonly: fixture.field.input.readOnly }
        }, mode)
        assert.deepEqual(effective, { disabled: mode === 'disabled' || mode === 'fieldset', readonly: mode === 'readonly' })
        if (completion === 'timer') await page.clock.runFor(750)
        else if (completion === 'Tab') await page.keyboard.press('Tab')
        else await page.locator('#after').click()
        const result = await page.evaluate(() => ({ value: fixture.printable(fixture.field.value), changes: fixture.changes, events: fixture.events }))
        const allowed = mode === 'legend'
        assert.deepEqual(result, { value: allowed ? families[family].value : null,
          changes: allowed ? [[families[family].value, 'select']] : [], events: allowed ? [[families[family].value, 'select']] : [] }, `${family}/${mode}/${completion}`)
        assert.equal(await wheel.getAttribute('data-input'), null)
        // Re-enable and select explicitly. The blocked pending confirmation
        // must not retire the field or suppress its next eligible action.
        await page.evaluate(() => {
          fixture.field.input.disabled = false; fixture.field.input.readOnly = false
          document.querySelector('#fieldset').disabled = false
        })
        await wheel.locator('[aria-selected=true]').click()
        assert.equal(await page.evaluate(() => fixture.printable(fixture.field.value)), families[family].value)
        assert.deepEqual(await page.evaluate(() => fixture.changes), [[families[family].value, 'select']])
      }
    } finally { await page.close() }
  })
}
