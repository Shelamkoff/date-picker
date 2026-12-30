import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })
const nativeUnicode = (process.env.BROWSER ?? 'chromium') === 'chromium'

async function openPage(page) {
  const fixture = new URL('./signed-year-typing.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="host" style="width:340px"></div><button id="outside">Outside</button>' }))
  await page.clock.install({ time: new Date('2026-03-25T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-03-25T13:00:00Z'))
  await page.goto(fixture)
  return nativeUnicode ? page.context().newCDPSession(page) : null
}

async function mount(page, { locale = 'en-US', loop = false, inline = true, initial = 3, min = -5, max = 5, kind = 'direct' } = {}) {
  await page.evaluate(async ({ locale, loop, inline, initial, min, max, kind }) => {
    window.fixture?.picker.destroy(); window.fixture?.release()
    const { DatePicker, createDatePickerInput, createPeriodPicker } = await import('./dist/index.js')
    const host = document.querySelector('#host')
    const keys = [], changes = [], events = []
    const date = (year, month = 6, day = 14) => { const d = new Date(0); d.setFullYear(year, month, day); d.setHours(0, 0, 0, 0); return d }
    const printable = value => value instanceof Date ? value.getFullYear() : value === null ? null : Number(value)
    const listenKey = event => keys.push([event.key, event.defaultPrevented, event.isTrusted])
    const listen = event => events.push([printable(event.detail.value), event.detail.reason])
    host.addEventListener('keydown', listenKey)
    host.addEventListener('date-picker-change', listen)
    const notify = (value, reason) => changes.push([printable(value), reason])
    const options = { inline, locale, loop, minDate: date(min, 0, 1), maxDate: date(max, 11, 31), now: () => date(3) }
    const picker = kind === 'period'
      ? createPeriodPicker(host, { view: 'wheel', precision: 'year', value: String(initial).padStart(4, '0'),
        min: String(min).padStart(4, '0'), max: String(max).padStart(4, '0'), locale, loop, onChange: notify })
      : kind === 'editable'
        ? createDatePickerInput(host, { view: 'wheel', format: 'iso', value: initial === null ? null : date(initial), options, onChange: notify })
        : new DatePicker(host, { ...options, value: initial === null ? null : date(initial), onChange: notify })
    window.fixture = { picker, keys, changes, events, printable, release: () => { host.removeEventListener('keydown', listenKey); host.removeEventListener('date-picker-change', listen) } }
    if (!inline && kind === 'direct') picker.open()
  }, { locale, loop, inline, initial, min, max, kind })
  const wheel = page.getByRole('listbox', { name: 'Year', exact: true })
  await wheel.focus(); await page.clock.runFor(64)
  return wheel
}

async function press(page, wheel, client, key) {
  if (key.length === 1 && key.charCodeAt(0) > 127) {
    if (client) {
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key })
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key })
    } else await wheel.evaluate((element, key) => element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })), key)
  } else await page.keyboard.press(key)
  await page.clock.runFor(20)
}

function state(wheel) {
  return wheel.evaluate(element => {
    const { picker, keys, changes, events, printable } = fixture
    const box = element.getBoundingClientRect(), center = (box.top + box.bottom) / 2
    const distance = option => { const r = option.getBoundingClientRect(); return Math.abs((r.top + r.bottom) / 2 - center) }
    const nearest = [...element.querySelectorAll('.sdp-wheel__option')].reduce((best, option) => distance(option) < distance(best) ? option : best)
    const selected = element.querySelector('[aria-selected=true]')
    return { value: printable(picker.value), buffer: element.getAttribute('data-input'),
      selected: Number(selected.dataset.value), active: Number(element.getRootNode().getElementById(element.getAttribute('aria-activedescendant')).dataset.value),
      centered: Number(nearest.dataset.value), distance: distance(nearest), keys: [...keys], changes: [...changes], events: [...events] }
  })
}

function assertValue(result, expected, initial, label) {
  assert.equal(result.value, expected, label)
  assert.equal(result.buffer, null, label)
  assert.equal(result.selected, expected ?? 3, label)
  assert.equal(result.active, result.selected, label)
  assert.equal(result.centered, result.selected, label)
  assert.ok(result.distance <= 1, label)
  const notifications = expected !== initial ? [[expected, 'select']] : []
  assert.deepEqual(result.changes, notifications, label)
  assert.deepEqual(result.events, notifications, label)
}

for (const locale of ['en-US', 'ar-EG', 'fa-IR']) {
  test(`signed year keyboard input distinguishes positive and negative Gregorian years (${locale})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', locale: 'en-US', reducedMotion: 'reduce' })
    try {
      const client = await openPage(page)
      const digit = locale === 'ar-EG' ? '٢' : locale === 'fa-IR' ? '۲' : '2'
      const sign = locale === 'fa-IR' ? '−' : '-'
      for (const loop of [false, true]) for (const inline of [false, true]) {
        for (const [initial, input, expected] of [[-3, ['2'], 2], [3, ['-', '2'], -2], [-3, [digit], 2],
          [3, [sign, digit], -2], [-3, ['0'], 0]]) {
          const wheel = await mount(page, { locale, loop, inline, initial })
          for (const key of input) await press(page, wheel, client, key)
          if (input[0] === '-' || input[0] === '−') {
            const pending = await state(wheel)
            assert.equal(pending.value, initial, 'the signed buffer remains uncommitted')
            assert.equal(pending.buffer, input.join(''))
            assert.equal(pending.active, expected)
            assert.deepEqual(pending.changes, [])
            assert.deepEqual(pending.events, [])
          }
          await press(page, wheel, client, 'Enter')
          const result = await state(wheel)
          assertValue(result, expected, initial, locale + ' ' + input.join(''))
          assert.ok(result.keys.every(([key, prevented, trusted]) => prevented &&
            (nativeUnicode || key.charCodeAt(0) <= 127 ? trusted : true)), 'recognized native keyboard events')
        }
      }
    } finally { await page.close() }
  })
}

test('invalid signed years cannot fall back to another sign or confirm an empty value', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    for (const loop of [false, true]) {
      for (const scenario of [
        { initial: -3, min: -5, max: -1, input: ['2'], expected: -3 },
        { initial: 3, min: 1, max: 5, input: ['-', '2'], expected: 3 },
        { initial: 3, min: -5, max: 15, input: ['-', '9', '1'], expected: 3 },
        { initial: 3, min: -5, max: 5, input: ['-', '0'], expected: 3 },
        { initial: 3, min: -5, max: 5, input: ['-'], expected: 3 },
        { initial: null, min: -5, max: 5, input: ['-'], expected: null },
        { initial: 3, min: -5, max: 5, input: ['-', 'Backspace', '2'], expected: 2 },
        { initial: 3, min: -5, max: 5, input: ['-', 'Delete', '2'], expected: 2 },
        { initial: 3, min: 1, max: 15, input: ['1', '9'], expected: 9 },
      ]) {
        const wheel = await mount(page, { ...scenario, loop })
        for (const key of scenario.input) await press(page, wheel, client, key)
        // Unavailable unsigned input already has no draft; Enter would
        // explicitly confirm an empty wheel, so only test signed rejection here.
        await press(page, wheel, client, 'Enter')
        assertValue(await state(wheel), scenario.expected, scenario.initial, JSON.stringify(scenario))
      }
    }
  } finally { await page.close() }
})

test('signed year buffering supports multi-digit edit, Tab, timer and blur without committing sign alone', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    for (const loop of [false, true]) {
      for (const scenario of [
        { input: ['-', '1', '2'], finish: 'Enter', expected: -12 },
        { input: ['-', '1', 'Backspace', '2', '1'], finish: 'Enter', expected: -21 },
        { input: ['-', '1'], finish: 'Tab', expected: -1 },
        { input: ['-', '1'], finish: 'timer', expected: -1 },
        { input: ['-'], finish: 'Tab', expected: 3 },
        { input: ['-'], finish: 'timer', expected: 3 },
        { input: ['-'], finish: 'blur', expected: 3 },
        { input: ['-', '9', '9'], finish: 'timer', expected: 3 },
      ]) {
        const wheel = await mount(page, { loop, initial: 3, min: -25, max: 25 })
        for (const key of scenario.input) await press(page, wheel, client, key)
        if (scenario.finish === 'timer') await page.clock.runFor(800)
        else if (scenario.finish === 'blur') { await page.locator('#outside').focus(); await page.clock.runFor(64) }
        else await press(page, wheel, client, scenario.finish)
        assertValue(await state(wheel), scenario.expected, 3, JSON.stringify(scenario))
      }
    }
  } finally { await page.close() }
})

test('positive-only editable and period year domains still reject negative typing', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    for (const kind of ['editable', 'period']) {
      const wheel = await mount(page, { kind, initial: 3, min: 1, max: 5, loop: true })
      await press(page, wheel, client, '-')
      await press(page, wheel, client, '2')
      await press(page, wheel, client, 'Enter')
      assertValue(await state(wheel), 3, 3, kind)
      await press(page, wheel, client, '2')
      await press(page, wheel, client, 'Enter')
      assertValue(await state(wheel), 2, 3, kind + ' positive recovery')
    }
  } finally { await page.close() }
})
