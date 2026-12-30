import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })
const nativeGreekKeys = (process.env.BROWSER ?? 'chromium') === 'chromium'
const initial = '2026-03-25T00:00:00.000Z'
const february = '2026-02-25T00:00:00.000Z'
const january = '2026-01-25T00:00:00.000Z'

async function openPage(page) {
  const fixture = new URL('./greek-sigma.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="host" style="width:340px"></div>' }))
  await page.clock.install({ time: new Date('2026-03-25T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-03-25T13:00:00Z'))
  await page.goto(fixture)
  return nativeGreekKeys ? page.context().newCDPSession(page) : null
}

async function mount(page, { locale = 'el-GR', loop = false, inline = true, labels = 'words', bounds = 'none' } = {}) {
  await page.evaluate(async ({ locale, loop, inline, labels, bounds }) => {
    window.fixture?.picker.destroy(); window.fixture?.release()
    const { DatePicker } = await import('./dist/index.js')
    const host = document.querySelector('#host')
    const keys = [], changes = [], events = []
    host.onkeydown = event => keys.push([event.key, event.defaultPrevented, event.isTrusted])
    const listen = event => events.push([event.detail.value.toISOString(), event.detail.reason])
    host.addEventListener('date-picker-change', listen)
    const formatMonth = month => {
      if (labels === 'separated') return month === 1 ? 'Μήνας Πρώτος' : month === 2 ? 'Μήνας Δεύτερος' : `Άλλος ${month}`
      if (labels === 'turkish') return month === 1 ? 'ışık' : month === 2 ? 'İnci' : `Ay ${month}`
      return month === 1 ? 'Πασχαλινός' : month === 2 ? 'Παστιτσάδας' : `Μήνας ${month}`
    }
    const picker = new DatePicker(host, { locale, loop, inline, value: new Date(2026, 2, 25), formatMonth,
      ...(bounds === 'exclude' ? { minDate: new Date(2026, 2, 1), maxDate: new Date(2026, 5, 30) } : bounds === 'february' ? { minDate: new Date(2026, 1, 1), maxDate: new Date(2026, 5, 30) } : {}),
      onChange: (value, reason) => changes.push([value.toISOString(), reason]) })
    window.fixture = { picker, keys, changes, events, release: () => host.removeEventListener('date-picker-change', listen) }
    if (!inline) picker.open()
  }, { locale, loop, inline, labels, bounds })
  const wheel = page.getByRole('listbox', { name: 'Month', exact: true })
  await wheel.focus(); await page.clock.runFor(64)
  return wheel
}

async function press(page, wheel, client, key) {
  if (client) {
    // Playwright's physical key map is US-only. CDP delivers the exact
    // Greek character as a trusted native keyboard event in Chromium.
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key })
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key })
  } else {
    // Other engines still exercise the same Unicode key value through
    // their native DOM dispatch, without claiming physical key delivery.
    await wheel.evaluate((element, key) => element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })), key)
  }
  await page.clock.runFor(20)
}

function state(wheel) {
  return wheel.evaluate(element => {
    const { picker, keys, changes, events } = fixture
    const bounds = element.getBoundingClientRect(), center = (bounds.top + bounds.bottom) / 2
    const distance = option => { const rect = option.getBoundingClientRect(); return Math.abs((rect.top + rect.bottom) / 2 - center) }
    const nearest = [...element.querySelectorAll('.sdp-wheel__option')].reduce((best, option) => distance(option) < distance(best) ? option : best)
    return { value: picker.value.toISOString(), buffer: element.getAttribute('data-input'),
      selected: element.querySelector('[aria-selected=true]').dataset.value,
      active: element.getRootNode().getElementById(element.getAttribute('aria-activedescendant')).dataset.value,
      centered: nearest.dataset.value, distance: distance(nearest), keys: [...keys], changes: [...changes], events: [...events] }
  })
}

const trace = input => Array.from(input, key => [key, true, nativeGreekKeys])

test('uppercase Greek sigma in a partial localized month label does not discard the typing buffer', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', locale: 'en-US', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    const wheel = await mount(page)
    for (const key of 'ΠΑΣ') await press(page, wheel, client, key)
    const prefix = await state(wheel)
    assert.deepEqual(prefix, { value: initial, buffer: 'ΠΑΣ', selected: '3', active: '2', centered: '2', distance: 0,
      keys: trace('ΠΑΣ'), changes: [], events: [] })
    await press(page, wheel, client, 'Τ'); await page.clock.runFor(64)
    assert.deepEqual(await state(wheel), { value: february, buffer: null, selected: '2', active: '2', centered: '2', distance: 0,
      keys: trace('ΠΑΣΤ'), changes: [[february, 'select']], events: [[february, 'select']] })
  } finally { await page.close() }
})

for (const locale of ['el-GR', 'en-US']) {
  test(`Greek medial/final sigma and mixed case preserve the same prefix and selected date (${locale})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', locale: 'tr-TR', reducedMotion: 'reduce' })
    try {
      const client = await openPage(page)
      for (const loop of [false, true]) for (const inline of [false, true]) {
        for (const [input, expected, month] of [['παστ', february, '2'], ['ΠΑΣΤ', february, '2'], ['ΠαςΤ', february, '2'], ['παςτ', february, '2'], ['ΠΑΣΧ', january, '1']]) {
          const wheel = await mount(page, { locale, loop, inline })
          for (const key of input.slice(0, -1)) await press(page, wheel, client, key)
          const prefix = await state(wheel)
          const message = `${locale}/${loop}/${inline}/${input}`
          assert.equal(prefix.value, initial, message)
          assert.equal(prefix.buffer, input.slice(0, -1), message)
          assert.equal(prefix.selected, '3', message)
          assert.equal(prefix.active, '2', message)
          assert.equal(prefix.centered, '2', message)
          assert.ok(prefix.distance <= 0.5, message)
          assert.deepEqual(prefix.keys, trace(input.slice(0, -1)), message)
          assert.deepEqual(prefix.changes, [], message)
          assert.deepEqual(prefix.events, [], message)
          await press(page, wheel, client, input.at(-1)); await page.clock.runFor(64)
          const result = await state(wheel)
          assert.equal(result.value, expected, message)
          assert.equal(result.buffer, null, message)
          assert.equal(result.selected, month, message)
          assert.equal(result.active, month, message)
          assert.equal(result.centered, month, message)
          assert.ok(result.distance <= 0.5, message)
          assert.deepEqual(result.keys, trace(input), message)
          assert.deepEqual(result.changes, [[expected, 'select']], message)
          assert.deepEqual(result.events, result.changes, message)
          for (const key of input) await press(page, wheel, client, key)
          assert.deepEqual((await state(wheel)).changes, result.changes, message)
          assert.deepEqual((await state(wheel)).events, result.events, message)
        }
      }
    } finally { await page.close() }
  })
}

test('Greek sigma equivalence also joins labels with a word separator without losing their buffer', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    for (const loop of [false, true]) for (const input of ['ΜΗΝΑΣΔ', 'μηναςδ', 'μηνασδ']) {
      const wheel = await mount(page, { loop, labels: 'separated' })
      for (const key of input.slice(0, -1)) await press(page, wheel, client, key)
      const prefix = await state(wheel)
      assert.equal(prefix.buffer, input.slice(0, -1))
      assert.equal(prefix.value, initial)
      assert.equal(prefix.active, '2')
      assert.deepEqual(prefix.changes, [])
      await press(page, wheel, client, input.at(-1)); await page.clock.runFor(64)
      const result = await state(wheel)
      assert.equal(result.value, february)
      assert.equal(result.buffer, null)
      assert.equal(result.centered, '2')
      assert.deepEqual(result.keys, trace(input))
      assert.deepEqual(result.changes, [[february, 'select']])
      assert.deepEqual(result.events, result.changes)
    }
  } finally { await page.close() }
})

test('Greek sigma normalization does not match unavailable months or publish duplicate selections', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    for (const loop of [false, true]) {
      const excluded = await mount(page, { loop, bounds: 'exclude' })
      for (const key of 'ΠΑΣΤ') await press(page, excluded, client, key)
      const rejected = await state(excluded)
      assert.equal(rejected.value, initial)
      assert.equal(rejected.selected, '3')
      assert.equal(rejected.active, '3')
      assert.equal(rejected.centered, '3')
      assert.equal(rejected.buffer, null)
      assert.deepEqual(rejected.changes, [])
      assert.deepEqual(rejected.events, [])
      assert.deepEqual(rejected.keys, Array.from('ΠΑΣΤ', key => [key, false, nativeGreekKeys]))
      await excluded.press('ArrowDown'); await page.clock.runFor(64)
      assert.equal((await state(excluded)).selected, '4')
      const bounded = await mount(page, { loop, bounds: 'february' })
      for (const key of 'ΠΑΣΤ') await press(page, bounded, client, key)
      const accepted = await state(bounded)
      assert.equal(accepted.value, february)
      assert.equal(accepted.selected, '2')
      assert.deepEqual(accepted.changes, [[february, 'select']])
      assert.deepEqual(accepted.events, accepted.changes)
      for (const key of 'παςτ') await press(page, bounded, client, key)
      assert.deepEqual((await state(bounded)).changes, accepted.changes)
      assert.deepEqual((await state(bounded)).events, accepted.events)
    }
  } finally { await page.close() }
})

test('locale-sensitive Turkish dotted and dotless I remain distinct alongside the Greek fold', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', locale: 'en-US', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    for (const loop of [false, true]) for (const [key, expected, month] of [['I', january, '1'], ['i', february, '2']]) {
      const wheel = await mount(page, { locale: 'tr-TR', loop, labels: 'turkish' })
      await press(page, wheel, client, key); await page.clock.runFor(64)
      const selected = await state(wheel)
      assert.equal(selected.value, expected)
      assert.equal(selected.selected, month)
      assert.equal(selected.active, month)
      assert.equal(selected.centered, month)
      assert.deepEqual(selected.changes, [[expected, 'select']])
      assert.deepEqual(selected.events, selected.changes)
    }
  } finally { await page.close() }
})

test('editing a Greek sigma preview retains the raw buffer and its ordinary cancellation contract', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const client = await openPage(page)
    for (const loop of [false, true]) {
      const wheel = await mount(page, { loop })
      for (const key of 'ΠΑΣ') await press(page, wheel, client, key)
      await wheel.press('Backspace'); await page.clock.runFor(20)
      const edited = await state(wheel)
      assert.equal(edited.buffer, 'ΠΑ')
      assert.equal(edited.value, initial)
      assert.equal(edited.centered, '2')
      await press(page, wheel, client, 'ς')
      assert.equal((await state(wheel)).buffer, 'ΠΑς')
      await wheel.press('Delete'); await page.clock.runFor(64)
      const canceled = await state(wheel)
      assert.equal(canceled.value, initial)
      assert.equal(canceled.buffer, null)
      assert.equal(canceled.selected, '3')
      assert.equal(canceled.active, '3')
      assert.equal(canceled.centered, '3')
      assert.deepEqual(canceled.changes, [])
      assert.deepEqual(canceled.events, [])
      for (const key of 'ΠΑΣΧ') await press(page, wheel, client, key)
      const accepted = await state(wheel)
      assert.equal(accepted.value, january)
      assert.deepEqual(accepted.changes, [[january, 'select']])
      assert.deepEqual(accepted.events, accepted.changes)
    }
  } finally { await page.close() }
})
