import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function openPage(page) {
  await page.clock.install({ time: new Date('2026-03-25T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-03-25T13:00:00Z'))
  await page.goto(url)
}

async function mount(page, { family = 'date', locale = 'fr-FR', loop = false, custom = '', bounded = false } = {}) {
  await page.evaluate(async ({ family, locale, loop, custom, bounded }) => {
    window.caseFixture?.picker.destroy()
    document.querySelector('#case-fixture')?.remove()
    const { DatePicker, createPeriodPicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    host.id = 'case-fixture'
    document.body.prepend(host)
    const changes = [], keys = [], events = []
    const text = value => value instanceof Date ? value.toISOString() : value
    const onChange = (value, reason) => changes.push([text(value), reason])
    host.addEventListener('keydown', event => keys.push([event.key, event.defaultPrevented, event.isTrusted]))
    host.addEventListener('date-picker-change', event => events.push([text(event.detail.value), event.detail.reason]))
    const formatMonth = custom === 'turkish'
      ? month => month === 1 ? 'ışık' : month === 2 ? 'İnci' : 'Ay ' + month
      : month => month === 1 ? 'Éclair' : month === 2 ? 'Été' : 'Mois ' + month
    const picker = family === 'period'
      ? createPeriodPicker(host, { view: 'wheel', locale, loop, value: '2026-03', onChange })
      : new DatePicker(host, { inline: true, locale, monthDisplay: 'long', loop, value: new Date(2026, 2, 25), onChange,
        ...(custom ? { formatMonth } : {}),
        ...(bounded ? { minDate: new Date(2026, 1, 1), maxDate: new Date(2026, 5, 30) } : {}),
      })
    window.caseFixture = { picker, changes, keys, events }
  }, { family, locale, loop, custom, bounded })
  const wheel = page.locator('#case-fixture [role="listbox"][aria-label="Month"]')
  await wheel.focus()
  await page.clock.runFor(64)
  return wheel
}

function state(wheel) {
  return wheel.evaluate(element => {
    const { picker, changes, keys, events } = caseFixture
    const bounds = element.getBoundingClientRect()
    const center = (bounds.top + bounds.bottom) / 2
    const distance = option => {
      const rect = option.getBoundingClientRect()
      return Math.abs((rect.top + rect.bottom) / 2 - center)
    }
    const nearest = [...element.querySelectorAll('.sdp-wheel__option')]
      .reduce((best, option) => distance(option) < distance(best) ? option : best)
    const active = element.ownerDocument.getElementById(element.getAttribute('aria-activedescendant'))
    return {
      value: picker.value instanceof Date ? picker.value.toISOString() : picker.value,
      centered: nearest.dataset.value, selected: element.querySelector('[aria-selected="true"]').dataset.value,
      active: active?.dataset.value, buffer: element.dataset.input ?? null,
      changes: [...changes], events: [...events], keys: [...keys],
    }
  })
}

async function press(page, key) {
  await page.keyboard.press(key)
  await page.clock.runFor(20)
}

const initial = family => family === 'period' ? '2026-03' : '2026-03-25T00:00:00.000Z'
const july = family => family === 'period' ? '2026-07' : '2026-07-25T00:00:00.000Z'
function keyTrace(text, uppercase = false) {
  return Array.from(text).flatMap(character => uppercase
    ? [['Shift', false, true], [character.toUpperCase(), true, true]]
    : [[character, true, true]])
}

for (const hostLocale of ['en-US', 'tr-TR']) {
  for (const family of ['date', 'period']) {
    test(`French month names are case-insensitive in ${hostLocale} (${family})`, async () => {
      const page = await browser.newPage({ locale: hostLocale, timezoneId: 'UTC', reducedMotion: 'reduce' })
      try {
        await openPage(page)
        for (const loop of [false, true]) for (const uppercase of [false, true]) {
          const wheel = await mount(page, { family, loop })
          const labels = await wheel.locator('[role="option"]').allTextContents()
          assert.ok(labels.some(label => /^juin/i.test(label)) && labels.some(label => /^juil/i.test(label)), labels.join(','))
          const text = 'juil'
          for (const character of text.slice(0, 3)) {
            await press(page, uppercase ? 'Shift+' + character.toUpperCase() : character)
          }
          const prefix = await state(wheel)
          assert.deepEqual(prefix, {
            value: initial(family), centered: '6', selected: '3', active: '6',
            buffer: uppercase ? 'JUI' : 'jui', changes: [], events: [],
            keys: keyTrace('jui', uppercase),
          })
          await press(page, uppercase ? 'Shift+L' : 'l')
          await page.clock.runFor(64)
          assert.deepEqual(await state(wheel), {
            value: july(family), centered: '7', selected: '7', active: '7',
            buffer: null, changes: [[july(family), 'select']], events: [[july(family), 'select']],
            keys: keyTrace(text, uppercase),
          })
        }
      } finally { await page.close() }
    })
  }
}

test('Turkish custom month labels match the configured locale and distinguish dotted I', async () => {
  const page = await browser.newPage({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const loop of [false, true]) {
      for (const [key, month] of [['Shift+I', '01'], ['i', '02']]) {
        const wheel = await mount(page, { custom: 'turkish', locale: 'tr-TR', loop })
        await press(page, key)
        await page.clock.runFor(64)
        const value = '2026-' + month + '-25T00:00:00.000Z'
        const selected = String(Number(month))
        assert.deepEqual(await state(wheel), {
          value, centered: selected, selected, active: selected, buffer: null,
          changes: [[value, 'select']], events: [[value, 'select']],
          keys: keyTrace('i', key !== 'i'),
        })
      }
      const bounded = await mount(page, { custom: 'turkish', locale: 'tr-TR', loop, bounded: true })
      await press(page, 'Shift+I')
      await page.clock.runFor(800)
      assert.deepEqual(await state(bounded), {
        value: initial('date'), centered: '3', selected: '3', active: '3', buffer: null,
        changes: [], events: [], keys: [['Shift', false, true], ['I', false, true]],
      })
      await press(page, 'i')
      await page.clock.runFor(64)
      const accepted = await state(bounded)
      assert.equal(accepted.value, '2026-02-25T00:00:00.000Z')
      assert.deepEqual(accepted.changes, [['2026-02-25T00:00:00.000Z', 'select']])
      assert.deepEqual(accepted.events, accepted.changes)
    }
  } finally { await page.close() }
})

test('custom label case-folding follows a runtime locale update with unchanged wheel items', async () => {
  const page = await browser.newPage({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const loop of [false, true]) {
      const wheel = await mount(page, { custom: 'turkish', locale: 'en-US', loop })
      const labels = await wheel.locator('[role="option"]').allTextContents()
      await press(page, 'Shift+I')
      await page.clock.runFor(64)
      assert.equal((await state(wheel)).value, '2026-02-25T00:00:00.000Z')
      await page.evaluate(() => {
        caseFixture.picker.setValue(new Date(2026, 2, 25))
        caseFixture.picker.update({ locale: 'tr-TR' })
        caseFixture.changes.length = caseFixture.keys.length = caseFixture.events.length = 0
      })
      assert.deepEqual(await wheel.locator('[role="option"]').allTextContents(), labels)
      await page.clock.runFor(64)
      await press(page, 'Shift+I')
      await page.clock.runFor(64)
      assert.deepEqual(await state(wheel), {
        value: '2026-01-25T00:00:00.000Z', centered: '1', selected: '1', active: '1', buffer: null,
        changes: [['2026-01-25T00:00:00.000Z', 'select']], events: [['2026-01-25T00:00:00.000Z', 'select']],
        keys: keyTrace('i', true),
      })
    }
  } finally { await page.close() }
})

test('locale-aware normalization keeps accent-insensitive matching and numeric input', async () => {
  const page = await browser.newPage({ locale: 'tr-TR', timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const loop of [false, true]) {
      const wheel = await mount(page, { custom: 'accents', locale: 'fr-FR', loop })
      await press(page, 'Shift+E')
      assert.equal((await state(wheel)).buffer, 'E')
      await press(page, 'Shift+T')
      await page.clock.runFor(64)
      assert.equal((await state(wheel)).value, '2026-02-25T00:00:00.000Z')
      await press(page, '1')
      await press(page, '2')
      await page.clock.runFor(64)
      assert.deepEqual(await state(wheel), {
        value: '2026-12-25T00:00:00.000Z', centered: '12', selected: '12', active: '12', buffer: null,
        changes: [['2026-02-25T00:00:00.000Z', 'select'], ['2026-12-25T00:00:00.000Z', 'select']],
        events: [['2026-02-25T00:00:00.000Z', 'select'], ['2026-12-25T00:00:00.000Z', 'select']],
        keys: [...keyTrace('et', true), ...keyTrace('12')],
      })
    }
  } finally { await page.close() }
})
