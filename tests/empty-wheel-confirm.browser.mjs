import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function openPage(page) {
  const fixture = new URL('./empty-wheel-confirm.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="./src/style.css"><form id="form"><div id="host"></div></form><button id="after">After</button>' }))
  await page.clock.setFixedTime(new Date('2026-07-25T09:45:00Z'))
  await page.goto(fixture)
}

const expected = {
  date: { value: '2026-07-25T00:00:00.000Z', text: '2026-07-25', label: 'Day', number: '25' },
  time: { value: '09:45', text: '09:45', label: 'Hours', number: '9' },
  period: { value: '2026-07', text: '2026-07', label: 'Month', number: '7' },
}

async function mount(page, family, { editable = false, loop = false, inline = true, singleton = true, disabled = false, readOnly = false } = {}) {
  await page.evaluate(async ({ family, editable, loop, inline, singleton, disabled, readOnly }) => {
    const { DatePicker, TimePicker, createPeriodPicker, createDatePickerInput } = await import('./dist/index.js')
    const host = document.querySelector('#host')
    window.fixture?.picker.destroy()
    window.fixture?.release()
    host.replaceChildren()
    const changes = [], events = [], keys = [], clicks = [], selections = []
    const printable = value => value instanceof Date ? value.toISOString() : value
    const onChange = (value, reason) => changes.push([printable(value), reason])
    host.onkeydown = event => keys.push([event.key, event.defaultPrevented, event.isTrusted])
    host.onclick = event => clicks.push([event.defaultPrevented, event.isTrusted])
    const date = new Date(2026, 6, 25)
    const options = family === 'date' ? { inline, loop, disabled, clearable: true, now: () => date,
      ...(singleton ? { minDate: date, maxDate: date } : {}) }
      : family === 'time' ? { inline, loop, disabled, clearable: true, now: () => new Date(2026, 6, 25, 9, 45),
        ...(singleton ? { minTime: '09:45', maxTime: '09:45' } : {}) }
      : { inline, loop, disabled, readOnly, clearable: true, view: 'wheel', min: '2026-07',
        max: singleton ? '2026-07' : '2026-12', onSelect: value => selections.push(value) }
    let picker
    if (editable) picker = createDatePickerInput(host, { view: family === 'date' ? 'wheel' : family,
      format: 'iso', name: 'selection', value: null, options, onChange })
    else picker = family === 'date' ? new DatePicker(host, { ...options, value: null, onChange })
      : family === 'time' ? new TimePicker(host, { ...options, value: null, onChange })
      : createPeriodPicker(host, { ...options, value: null, onChange })
    const eventListener = event => events.push([printable(event.detail.value), event.detail.reason])
    host.addEventListener('date-picker-change', eventListener)
    window.fixture = { picker, changes, events, keys, clicks, selections, printable, release: () => host.removeEventListener('date-picker-change', eventListener) }
    if (!inline) picker.open?.()
  }, { family, editable, loop, inline, singleton, disabled, readOnly })
  return page.getByRole('listbox', { name: expected[family].label, exact: true })
}

function state(wheel) {
  return wheel.evaluate(element => {
    const { picker, changes, events, keys, clicks, selections, printable } = fixture
    const selected = element.querySelector('[aria-selected=true]')
    const active = element.getRootNode().getElementById(element.getAttribute('aria-activedescendant'))
    return { value: printable(picker.value), text: picker.input?.value ?? null,
      selected: selected?.dataset.value, active: active?.dataset.value, form: picker.input ? new FormData(document.querySelector('#form')).get('selection') : null, changes: [...changes], events: [...events], keys: [...keys], clicks: [...clicks], selections: [...selections] }
  })
}

test('a direct empty DatePicker can select its only allowed date by clicking the centered option', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    const wheel = await mount(page, 'date')
    const original = await state(wheel)
    assert.equal(original.value, null)
    assert.equal(original.active, '25')
    assert.equal(await wheel.locator('[role=option]:not([aria-disabled=true])').count(), 1)
    await wheel.locator('[aria-selected=true]').click()
    const selected = await state(wheel)
    assert.equal(selected.value, expected.date.value)
    assert.deepEqual(selected.changes, [[expected.date.value, 'select']])
    assert.deepEqual(selected.events, selected.changes)
    assert.deepEqual(selected.clicks, [[false, true]])
    await wheel.locator('[aria-selected=true]').click()
    const repeated = await state(wheel)
    assert.deepEqual(repeated.changes, selected.changes)
    assert.deepEqual(repeated.events, selected.events)
  } finally { await page.close() }
})

async function confirm(page, wheel, family, method) {
  if (method === 'click') await wheel.locator('[aria-selected=true]').click()
  else {
    await wheel.focus()
    if (method === 'typed') for (const digit of expected[family].number) await page.keyboard.press(digit)
    else await page.keyboard.press(method)
  }
}

for (const family of ['date', 'time', 'period']) for (const editable of [false, true]) {
  test(`${family} ${editable ? 'editable' : 'direct'} wheel confirms its current draft with pointer, keyboard, and typed options`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await openPage(page)
      for (const singleton of [true, false]) for (const loop of [false, true]) {
        for (const method of ['click', 'Enter', 'Space', 'typed']) {
          const inline = family === 'period' && !editable || method === 'click' || method === 'typed'
          const wheel = await mount(page, family, { editable, singleton, loop, inline })
          const original = await state(wheel)
          assert.equal(original.value, null)
          assert.equal(original.selected, expected[family].number)
          assert.equal(original.active, expected[family].number)
          assert.equal(original.text, editable ? '' : null)
          await confirm(page, wheel, family, method)
          const result = await state(wheel)
          const message = `${family}/${editable}/${singleton}/${loop}/${method}`
          assert.equal(result.value, expected[family].value, message)
          assert.equal(result.selected, expected[family].number, message)
          assert.equal(result.active, expected[family].number, message)
          assert.equal(result.text, editable ? expected[family].text : null, message)
          assert.equal(result.form, editable ? expected[family].text : null, message)
          assert.deepEqual(result.changes, [[expected[family].value, 'select']], message)
          assert.deepEqual(result.events, result.changes, message)
          assert.deepEqual(result.selections, family === 'period' ? [expected[family].value] : [], message)
          if (method === 'click') assert.deepEqual(result.clicks, [[false, true]], message)
          else assert.ok(result.keys.some(([, accepted, trusted]) => accepted && trusted), message)
          await confirm(page, wheel, family, method)
          const repeat = await state(wheel)
          assert.deepEqual(repeat.changes, result.changes, message)
          assert.deepEqual(repeat.events, result.events, message)
          assert.deepEqual(repeat.selections, result.selections, message)
        }
      }
    } finally { await page.close() }
  })
}

test('navigation boundaries, canceled confirmation and invalid typing do not establish an empty selection', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const loop of [false, true]) {
      const wheel = await mount(page, 'date', { loop })
      await wheel.focus()
      for (const key of ['Home', 'End', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'q', 'Control+Enter', 'Alt+Enter', 'Meta+Enter', 'Shift+Space']) await page.keyboard.press(key)
      await wheel.evaluate(element => element.closest('#host').addEventListener('keydown', event => event.preventDefault(), { once: true, capture: true }))
      await page.keyboard.press('Enter')
      await wheel.evaluate(element => element.closest('#host').addEventListener('click', event => event.preventDefault(), { once: true, capture: true }))
      await wheel.locator('[aria-selected=true]').click()
      assert.deepEqual((await state(wheel)).changes, [])
      assert.equal((await state(wheel)).value, null)
      assert.deepEqual((await state(wheel)).events, [])
      await wheel.press('Enter')
      assert.equal((await state(wheel)).value, expected.date.value)
    }
  } finally { await page.close() }
})

test('a pending same-draft typed month can be confirmed with Enter or Tab, but Space discards a pending preview', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const [key, commits] of [['Enter', true], ['Tab', true], ['Space', false]]) {
      await page.evaluate(async () => {
        window.fixture?.picker.destroy(); window.fixture?.release()
        const { DatePicker } = await import('./dist/index.js')
        const host = document.querySelector('#host')
        host.replaceChildren()
        const changes = [], events = [], keys = [], clicks = [], selections = []
        const printable = value => value instanceof Date ? value.toISOString() : value
        const listener = event => events.push([printable(event.detail.value), event.detail.reason])
        host.addEventListener('date-picker-change', listener)
        const picker = new DatePicker(host, { inline: true, value: null, locale: 'fr-FR', monthDisplay: 'long', now: () => new Date(2026, 6, 25),
          onChange: (value, reason) => changes.push([printable(value), reason]) })
        window.fixture = { picker, changes, events, keys, clicks, selections, printable, release: () => host.removeEventListener('date-picker-change', listener) }
      })
      const month = page.getByRole('listbox', { name: 'Month', exact: true })
      await month.focus(); await page.keyboard.press('j')
      assert.equal(await month.getAttribute('data-input'), 'j')
      const pending = await state(month)
      assert.equal(pending.value, null)
      assert.equal(pending.selected, '7')
      assert.equal(pending.active, '7')
      await page.keyboard.press(key)
      const after = await state(month)
      assert.equal(after.value, commits ? expected.date.value : null)
      assert.deepEqual(after.changes, commits ? [[expected.date.value, 'select']] : [])
      assert.deepEqual(after.events, after.changes)
      assert.equal(await month.getAttribute('data-input'), null)
    }
  } finally { await page.close() }
})

test('disabled, read-only, and dynamically disabled editable wheels cannot confirm an empty value', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const [family, options] of [['date', { disabled: true }], ['time', { disabled: true }], ['period', { readOnly: true }]]) {
      const wheel = await mount(page, family, options)
      await wheel.locator('[aria-selected=true]').click({ force: true })
      await wheel.evaluate(element => element.focus())
      await page.keyboard.press('Enter'); await page.keyboard.press('Space')
      assert.equal((await state(wheel)).value, null)
      assert.deepEqual((await state(wheel)).changes, [])
    }
    for (const family of ['date', 'time', 'period']) {
      const wheel = await mount(page, family, { editable: true, inline: false })
      await page.evaluate(() => { fixture.picker.input.disabled = true })
      await wheel.locator('[aria-selected=true]').click({ force: true })
      assert.equal((await state(wheel)).value, null)
      assert.deepEqual((await state(wheel)).changes, [])
      await page.evaluate(() => { fixture.picker.input.disabled = false; fixture.picker.open() })
      await wheel.locator('[aria-selected=true]').click()
      assert.equal((await state(wheel)).value, expected[family].value)
    }
  } finally { await page.close() }
})

test('clearing an inline date preserves the last draft for explicit re-selection without duplicate events', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    const wheel = await mount(page, 'date', { singleton: false })
    await wheel.press('ArrowDown')
    const date26 = '2026-07-26T00:00:00.000Z'
    assert.equal((await state(wheel)).value, date26)
    await page.evaluate(() => fixture.picker.clear())
    assert.equal((await state(wheel)).value, null)
    assert.equal((await state(wheel)).selected, '26')
    await wheel.press('Enter')
    await wheel.press('Enter')
    const result = await state(wheel)
    assert.equal(result.value, date26)
    assert.deepEqual(result.changes, [[date26, 'select'], [null, 'clear'], [date26, 'select']])
    assert.deepEqual(result.events, result.changes)
  } finally { await page.close() }
})

test('native touch taps confirm the only enabled draft option once', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', hasTouch: true, reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const family of ['date', 'time', 'period']) {
      const wheel = await mount(page, family, { loop: true })
      await wheel.locator('[aria-selected=true]').tap()
      const result = await state(wheel)
      assert.equal(result.value, expected[family].value)
      assert.deepEqual(result.changes, [[expected[family].value, 'select']])
      assert.deepEqual(result.events, result.changes)
      assert.deepEqual(result.clicks, [[false, true]])
      await wheel.locator('[aria-selected=true]').tap()
      const repeat = await state(wheel)
      assert.deepEqual(repeat.changes, result.changes)
      assert.deepEqual(repeat.events, result.events)
    }
  } finally { await page.close() }
})
