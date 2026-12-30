import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

test('effectively disabled editable inputs cannot open a panel until reenabled', async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const receipts = []
      const cases = [
        { view: 'wheel', value: new Date(2026, 6, 14) },
        { view: 'calendar', value: new Date(2026, 6, 14) },
        { view: 'time', value: '10:15' },
        { view: 'period', value: '2026-07' }
      ]
      for (const tree of ['light', 'closed']) for (const mode of ['input', 'fieldset', 'legend']) {
        for (const item of cases) {
          const host = document.createElement('div')
          document.body.append(host)
          const root = tree === 'closed' ? host.attachShadow({ mode: 'closed' }) : host
          const fieldset = document.createElement('fieldset')
          root.append(fieldset)
          const mount = mode === 'legend' ? fieldset.appendChild(document.createElement('legend')) : fieldset
          let changes = 0
          const picker = createDatePickerInput(mount, { ...item, onChange: () => { changes++ } })
          const expanded = () => picker.input.getAttribute('aria-expanded') === 'true'
          const disable = flag => { if (mode === 'input') picker.input.disabled = flag; else fieldset.disabled = flag }
          try {
            disable(true)
            const effectiveDisabled = picker.input.matches(':disabled')
            picker.open()
            const disabledOpen = expanded()
            picker.close()
            const next = item.view === 'time' ? '11:30' : item.view === 'period' ? '2026-08' : new Date(2026, 6, 15)
            picker.value = next
            const programmatic = picker.value instanceof Date
              ? picker.value.getTime() === next.getTime() : picker.value === next
            disable(false)
            picker.open()
            const enabledOpen = expanded()
            receipts.push({ tree, mode, view: item.view, effectiveDisabled, disabledOpen, enabledOpen, programmatic, changes })
          } finally { picker.destroy(); host.remove() }
        }
      }
      return receipts
    })
    assert.equal(result.length, 24)
    assert.deepEqual(result.filter(row => row.disabledOpen === row.effectiveDisabled || !row.enabledOpen || !row.programmatic || row.changes !== 0), [])
  } finally { await page.close() }
})

test('wheel panel cannot change an effectively disabled field already open', async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await page.goto(url)
    await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const host = document.createElement('fieldset')
      host.id = 'disabled-popup-host'
      host.style.cssText = 'position:fixed;top:100px;left:100px;width:300px;z-index:100'
      document.body.append(host)
      window.changes = []
      window.disabledPicker = createDatePickerInput(host, { view: 'time', value: '10:15', onChange: value => changes.push(value) })
      disabledPicker.open()
      disabledPicker.element.querySelector('[role=listbox][aria-label=Hours]').focus()
      host.disabled = true
    })
    await page.keyboard.press('ArrowDown')
    const result = await page.evaluate(() => ({
      value: disabledPicker.value, text: disabledPicker.input.value, changes,
      disabled: disabledPicker.input.matches(':disabled'),
    }))
    assert.deepEqual(result, { value: '10:15', text: '10:15', changes: [], disabled: true })
  } finally { await page.close() }
})

for (const family of ['wheel', 'calendar', 'time', 'period']) {
  test(`${family} panel blocks a trusted user selection while input is disabled and resumes after reenabling`, async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await page.goto(url)
      await page.evaluate(async family => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const host = document.createElement('div')
        host.id = 'disabled-popup-host'
        host.style.cssText = 'position:fixed;top:100px;left:100px;width:300px;z-index:100'
        document.body.append(host)
        window.changes = []
        const value = family === 'time' ? '10:15' : family === 'period' ? '2026-07' : new Date(2026, 6, 14)
        const format = (value) => value instanceof Date ? value.toISOString().slice(0, 10) : value
        window.disabledPicker = createDatePickerInput(host, { view: family, format: 'iso', value,
          onChange: value => changes.push(format(value)) })
        window.readDisabledPicker = () => ({ value: format(disabledPicker.value), changes: [...changes] })
        disabledPicker.open()
      }, family)
      const target = family === 'calendar' ? page.locator('#disabled-popup-host .sdp-calendar__day:not(.is-outside)').filter({ hasText: /^15$/ })
        : family === 'period' ? page.locator('#disabled-popup-host button[value="2026-08"]')
          : page.locator('#disabled-popup-host [role=listbox][aria-label="' + (family === 'time' ? 'Hours' : 'Day') + '"]')
      const select = family === 'calendar' || family === 'period'
        ? async () => target.click()
        : async () => { await target.focus(); await page.keyboard.press('ArrowDown') }
      await page.evaluate(() => { disabledPicker.input.disabled = true })
      const before = await page.evaluate(() => readDisabledPicker())
      await select()
      assert.deepEqual(await page.evaluate(() => readDisabledPicker()), before)
      await page.evaluate(() => { disabledPicker.input.disabled = false })
      await select()
      const after = await page.evaluate(() => readDisabledPicker())
      const expected = family === 'time' ? '11:15' : family === 'period' ? '2026-08' : '2026-07-15'
      assert.equal(after.value, expected)
      assert.deepEqual(after.changes, [expected])
    } finally { await page.close() }
  })
}
