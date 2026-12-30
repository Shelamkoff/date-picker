import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

async function mount(page, url, inline, disabled) {
  const fixture = new URL('disabled-wheel-accessibility.html', url).href
  await page.route(fixture, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><button id="before">Before</button><div id="mount" style="width:350px"></div><button id="after">After</button>',
  }))
  await page.goto(fixture)
  await page.evaluate(async ({ inline, disabled }) => {
    const { DatePicker } = await import('./dist/index.js')
    window.events = []
    window.keys = []
    document.addEventListener('keydown', event => keys.push([event.key, event.shiftKey, event.isTrusted]), true)
    window.picker = new DatePicker(document.querySelector('#mount'), {
      inline, disabled, enableTime: true, value: new Date(2026, 6, 14),
      onChange(value, reason) { events.push([value.toISOString(), reason]) },
    })
    window.readWheels = () => [...document.querySelectorAll('#mount [role=listbox]')].map(wheel => ({
      label: wheel.getAttribute('aria-label'), disabled: wheel.getAttribute('aria-disabled'), tab: wheel.tabIndex,
    }))
    window.readFocus = () => ({
      id: document.activeElement.id,
      label: document.activeElement.getAttribute('aria-label'),
      role: document.activeElement.getAttribute('role'),
    })
  }, { inline, disabled })
}
const labels = ['Day', 'Month', 'Year', 'Hours', 'Minutes']
const expectedWheels = disabled => labels.map(label => ({ label, disabled: disabled ? 'true' : null, tab: disabled ? -1 : 0 }))

test('disabled inline wheels expose disabled semantics and leave the native Tab sequence', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await mount(page, url, true, true)
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(true))
    for (const listbox of await page.getByRole('listbox').all()) {
      assert.equal(await listbox.isDisabled(), true)
      assert.match((await listbox.ariaSnapshot()).split('\n')[0], /\[disabled\]/)
    }
    await page.locator('#before').focus()
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => readFocus().id), 'after')
    await page.keyboard.press('Shift+Tab')
    assert.equal(await page.evaluate(() => readFocus().id), 'before')
    await page.evaluate(() => { picker.setValue(new Date(2026, 6, 15)); picker.update({ disabled: false }) })
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(false))
    for (const listbox of await page.getByRole('listbox').all()) {
      assert.equal(await listbox.isDisabled(), false)
      assert.doesNotMatch((await listbox.ariaSnapshot()).split('\n')[0], /\[disabled\]/)
    }
    await page.keyboard.press('Tab')
    assert.deepEqual(await page.evaluate(() => readFocus()), { id: '', label: 'Day', role: 'listbox' })
    await page.keyboard.press('ArrowDown')
    assert.deepEqual(await page.evaluate(() => ({ value: picker.value.toISOString(), events })), {
      value: '2026-07-16T00:00:00.000Z', events: [['2026-07-16T00:00:00.000Z', 'select']],
    })
    await page.evaluate(() => picker.update({ disabled: true }))
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(true))
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.evaluate(() => picker.value.toISOString()), '2026-07-16T00:00:00.000Z')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => readFocus().id), 'after')
    await page.evaluate(() => picker.update({ disabled: false }))
    await page.getByRole('listbox', { name: 'Day' }).focus()
    await page.evaluate(() => picker.update({ disabled: true }))
    await page.keyboard.press('Shift+Tab')
    assert.equal(await page.evaluate(() => readFocus().id), 'before')
    assert.ok(await page.evaluate(() => keys.length > 0 && keys.every(key => key[2])))
  } finally { await browser.close() }
})

test('closed, open, and dynamically disabled popup cycles restore only interactive wheel tab stops', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await mount(page, url, false, true)
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(true))
    await page.evaluate(() => picker.open())
    assert.equal(await page.evaluate(() => picker.isOpen), false)
    await page.locator('#before').focus()
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => readFocus().id), 'after')
    await page.evaluate(() => picker.update({ disabled: false }))
    await page.evaluate(() => picker.open())
    await page.waitForFunction(() => readFocus().role === 'listbox')
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(false))
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => picker.isOpen), false)
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(true))
    await page.evaluate(() => picker.open())
    await page.waitForFunction(() => readFocus().role === 'listbox')
    await page.evaluate(() => picker.update({ disabled: true }))
    assert.equal(await page.evaluate(() => picker.isOpen), false)
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(true))
    await page.locator('#before').focus()
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => readFocus().id), 'after')
    await page.evaluate(() => picker.update({ disabled: false }))
    await page.evaluate(() => picker.open())
    await page.waitForFunction(() => readFocus().role === 'listbox')
    assert.deepEqual(await page.evaluate(() => readWheels()), expectedWheels(false))
  } finally { await browser.close() }
})

test('wheel-backed read-only period keeps disabled mapping and does not change calendar period navigation', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    const fixture = new URL('readonly-period-accessibility.html', url).href
    await page.route(fixture, route => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><button id="before">Before</button><div id="wheel" style="width:350px"></div><button id="after">After</button><div id="calendar" style="width:350px"></div>',
    }))
    await page.goto(fixture)
    await page.evaluate(async () => {
      const { createPeriodPicker } = await import('./dist/index.js')
      window.events = []
      window.wheel = createPeriodPicker(document.querySelector('#wheel'), { view: 'wheel', value: '2026-07', readOnly: true, onChange: value => events.push(value) })
      window.calendar = createPeriodPicker(document.querySelector('#calendar'), { view: 'calendar', value: '2026-07', readOnly: true })
      window.readPeriod = () => ({
        wheels: [...document.querySelectorAll('#wheel [role=listbox]')].filter(el => el.getClientRects().length).map(el => [el.getAttribute('aria-disabled'), el.tabIndex]),
        calendar: [...document.querySelectorAll('#calendar .sdp-period__cell')].filter(el => el.tabIndex === 0)
          .map(el => [el.value, el.disabled, el.getAttribute('aria-disabled')]),
      })
    })
    assert.deepEqual(await page.evaluate(() => readPeriod()), {
      wheels: [['true', -1], ['true', -1]], calendar: [['2026-07', false, 'true']],
    })
    await page.locator('#before').focus()
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'after')
    await page.evaluate(() => { wheel.setValue('2026-08'); wheel.update({ readOnly: false }) })
    assert.deepEqual(await page.evaluate(() => ({ value: wheel.value, events, wheels: readPeriod().wheels })), {
      value: '2026-08', events: [], wheels: [[null, 0], [null, 0]],
    })
    await page.locator('#wheel [role=listbox][aria-label=Month]').focus()
    await page.keyboard.press('ArrowDown')
    assert.deepEqual(await page.evaluate(() => ({ value: wheel.value, events })), { value: '2026-09', events: ['2026-09'] })
  } finally { await browser.close() }
})
