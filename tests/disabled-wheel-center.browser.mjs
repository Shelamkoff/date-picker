import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const configurations = [
  { family: 'date', first: '2026-07-25T20:30:00', second: '2027-09-18T16:45:00',
    initial: [25, 7, 2026, 20, 30], updated: [18, 9, 2027, 16, 45], typed: 'Day', preview: 1 },
  { family: 'time', first: '20:30', second: '16:45',
    initial: [20, 30], updated: [16, 45], typed: 'Hours', preview: 1 },
  { family: 'period-month', first: '2026-07', second: '2027-09',
    initial: [7, 2026], updated: [9, 2027], typed: 'Month', preview: 1 },
  { family: 'period-year', first: '2026', second: '2027',
    initial: [2026], updated: [2027] },
]

async function mount(page, config, { embedded = false, loop = false, disabled = true, hidden = false, readOnly = false } = {}) {
  const location = new URL('disabled-wheel-center-harness.html', url).href
  await page.route(location, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><body><button id="before">Before</button><div id="scroll" style="width:440px;height:340px;overflow:auto"><div style="height:80px"></div><div id="host" style="width:360px"></div><div style="height:650px"></div></div><button id="after">After</button></body>' }))
  await page.goto(location)
  await page.evaluate(async ({ config, embedded, loop, disabled, hidden, readOnly }) => {
    const { DatePicker, TimePicker, createPeriodPicker, createDatePickerInput } = await import('./dist/index.js')
    const host = document.querySelector('#host')
    host.hidden = hidden
    const changes = []
    const convert = value => config.family === 'date' ? new Date(value) : value
    const common = { inline: true, disabled, loop, visibleRows: 3, locale: 'en-US',
      ...(config.family === 'date' ? { enableTime: true } : {}),
      ...(config.family.startsWith('period') ? { view: 'wheel', precision: config.family.split('-')[1], readOnly } : {}) }
    const picker = embedded
      ? createDatePickerInput(host, { view: config.family === 'date' ? 'wheel' : config.family.startsWith('period') ? 'period' : 'time',
        value: convert(config.first), format: 'iso', options: common, onChange: (_, reason) => changes.push(reason) })
      : config.family === 'date' ? new DatePicker(host, { ...common, value: convert(config.first), onChange: (_, reason) => changes.push(reason) })
        : config.family === 'time' ? new TimePicker(host, { ...common, value: config.first, onChange: (_, reason) => changes.push(reason) })
          : createPeriodPicker(host, { ...common, value: config.first, onChange: (_, reason) => changes.push(reason) })
    window.fixture = { picker, host, changes, convert,
      assign(value) { if (embedded) picker.value = convert(value); else picker.setValue(convert(value)) },
      wheels() { return [...host.querySelectorAll('[role="listbox"]')].filter(wheel => wheel.getClientRects().length > 0) },
      read() {
        return { wheels: this.wheels().map(wheel => {
          const box = wheel.getBoundingClientRect(), center = (box.top + box.bottom) / 2
          const options = [...wheel.querySelectorAll('.sdp-wheel__option')]
          const centers = options.map(option => ({ option,
            distance: Math.abs((option.getBoundingClientRect().top + option.getBoundingClientRect().bottom) / 2 - center) }))
          const nearest = centers.sort((a, b) => a.distance - b.distance)[0]
          const selected = wheel.querySelector('[aria-selected="true"]')
          return { label: wheel.getAttribute('aria-label'), center: Number(nearest?.option.dataset.value),
            distance: nearest?.distance, selected: Number(selected?.dataset.value),
            centerSelected: nearest?.option.classList.contains('is-selected'), preview: wheel.dataset.input ?? null,
            activeSelected: wheel.getAttribute('aria-activedescendant') === selected?.id,
            disabled: wheel.getAttribute('aria-disabled') === 'true', tab: wheel.tabIndex, scroll: wheel.scrollTop }
        }), value: picker.value instanceof Date ? picker.value.toISOString() : picker.value,
        changes: [...changes], parentScroll: document.querySelector('#scroll').scrollTop }
      },
    }
    if (hidden) host.hidden = false
  }, { config, embedded, loop, disabled, hidden, readOnly })
  await frames(page)
}

async function frames(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
}

const state = page => page.evaluate(() => fixture.read())

function assertCentered(result, expected, disabled, label) {
  assert.deepEqual(result.wheels.map(wheel => wheel.selected), expected, `${label}: committed options`)
  assert.deepEqual(result.wheels.map(wheel => wheel.center), expected, `${label}: visible center`)
  assert.ok(result.wheels.every(wheel => wheel.distance <= 1 && wheel.centerSelected
    && wheel.preview === null && wheel.activeSelected && wheel.disabled === disabled
    && wheel.tab === (disabled ? -1 : 0)), label + ' centered accessible state')
}

for (const config of configurations) for (const embedded of [false, true]) {
  test(`disabled inline ${config.family} synchronizes committed values (${embedded ? 'editable' : 'direct'})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      for (const loop of [false, true]) {
        await mount(page, config, { embedded, loop, disabled: true, hidden: loop })
        try {
          const initial = await state(page)
          assertCentered(initial, config.initial, true, 'initial disabled')
          await page.evaluate(second => fixture.assign(second), config.second)
          await frames(page)
          assertCentered(await state(page), config.updated, true, 'disabled explicit value')
          await page.evaluate(() => { fixture.host.style.width = '300px' })
          if (!embedded) await page.evaluate(loop => fixture.picker.update({ visibleRows: 5, loop: !loop }), loop)
          await frames(page)
          assertCentered(await state(page), config.updated, true, 'disabled geometry/options change')
          assert.deepEqual((await state(page)).changes, [])
          if (!embedded) {
            await page.evaluate(() => fixture.picker.update({ disabled: false }))
            await frames(page)
            assertCentered(await state(page), config.updated, false, 'reenabled')
            await page.locator('#host [role="listbox"]').filter({ visible: true }).first().focus()
            await page.keyboard.press('ArrowDown')
            assert.equal((await state(page)).changes.length, 1)
          }
        } finally { await page.evaluate(() => fixture.picker.destroy()) }
      }
    } finally { await page.close() }
  })
}

for (const config of configurations.filter(config => config.typed)) {
  test(`disabling an active inline ${config.family} retires its visible typing preview`, async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      for (const loop of [false, true]) {
        await mount(page, config, { disabled: false, loop })
        const wheel = page.getByRole('listbox', { name: config.typed, exact: true })
        await wheel.focus()
        await page.keyboard.press('1')
        const preview = (await state(page)).wheels.find(w => w.label === config.typed)
        assert.equal(preview.preview, '1')
        assert.equal(preview.center, config.preview)
        await page.evaluate(() => fixture.picker.update({ disabled: true }))
        await frames(page)
        assertCentered(await state(page), config.initial, true, 'disabled preview retirement')
        await page.keyboard.press('Tab')
        await page.waitForTimeout(750)
        assertCentered(await state(page), config.initial, true, 'disabled after old timer/blur')
        assert.deepEqual((await state(page)).changes, [])
        await page.evaluate(() => fixture.picker.update({ disabled: false }))
        await frames(page)
        assertCentered(await state(page), config.initial, false, 'reenabled')
        await page.evaluate(() => fixture.picker.destroy())
      }
    } finally { await page.close() }
  })
}

test('disabled wheel native mouse scroll transfers to the parent without displacing its committed center', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    for (const loop of [false, true]) {
      const config = configurations[0]
      await mount(page, config, { disabled: false, loop })
      await page.evaluate(() => fixture.picker.update({ disabled: true }))
      await frames(page)
      const before = await state(page)
      assertCentered(before, config.initial, true, 'before native scroll')
      await page.locator('#host [aria-label="Day"]').hover()
      await page.mouse.wheel(0, 120)
      await page.waitForTimeout(250)
      const after = await state(page)
      assertCentered(after, config.initial, true, 'native scroll while disabled')
      assert.ok(after.parentScroll > before.parentScroll + 10, 'the native wheel scrolled its surrounding container')
      assert.deepEqual(after.changes, [])
      await page.evaluate(() => { fixture.picker.update({ disabled: false }); document.querySelector('#scroll').scrollTop = 0 })
      await frames(page)
      await page.locator('#host [aria-label="Day"]').hover()
      await page.mouse.wheel(0, 120)
      await page.waitForFunction(() => fixture.changes.length === 1)
      const enabled = await state(page)
      assertCentered(enabled, [26, 7, 2026, 20, 30], false, 'enabled native wheel')
      assert.equal(enabled.parentScroll, 0)
      await page.evaluate(() => fixture.picker.destroy())
    }
  } finally { await page.close() }
})

test('disabled wheel native touch pan scrolls the parent and preserves the disabled center', {
  skip: process.env.BROWSER && process.env.BROWSER !== 'chromium',
}, async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', hasTouch: true, reducedMotion: 'reduce' })
  try {
    const cdp = await page.context().newCDPSession(page)
    for (const loop of [false, true]) {
      const config = configurations[0]
      await mount(page, config, { disabled: false, loop })
      await page.evaluate(() => fixture.picker.update({ disabled: true }))
      await frames(page)
      const before = await state(page)
      assertCentered(before, config.initial, true, 'before native touch')
      const box = await page.locator('#host [aria-label="Day"]').boundingBox()
      const x = box.x + box.width / 2, y = box.y + box.height * 0.75
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
      for (let distance = 15; distance <= 90; distance += 15) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - distance, id: 1 }] })
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(250)
      const after = await state(page)
      assertCentered(after, config.initial, true, 'native touch while disabled')
      assert.ok(after.parentScroll > before.parentScroll + 10, 'the native touch pan scrolled its surrounding container')
      assert.deepEqual(after.changes, [])
      await page.evaluate(() => fixture.picker.destroy())
    }
  } finally { await page.close() }
})

test('wheel period read-only mapping keeps its committed visible value', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const config = configurations[2]
    await mount(page, config, { disabled: false, readOnly: true, loop: true })
    assertCentered(await state(page), config.initial, true, 'read-only')
    await page.evaluate(second => fixture.assign(second), config.second)
    await frames(page)
    assertCentered(await state(page), config.updated, true, 'read-only explicit value')
    assert.deepEqual((await state(page)).changes, [])
  } finally { await page.close() }
})

test('disabling an inline wheel during its native scroll retires the uncommitted position', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    const config = configurations[0]
    for (const loop of [false, true]) {
      await mount(page, config, { disabled: false, loop })
      await page.evaluate(() => {
        const wheel = fixture.wheels().find(w => w.getAttribute('aria-label') === 'Day')
        wheel.addEventListener('wheel', event => {
          window.pendingWheel = { trusted: event.isTrusted, ...fixture.read() }
          fixture.picker.update({ disabled: true })
        }, { once: true })
      })
      await page.locator('#host [aria-label="Day"]').hover()
      await page.mouse.wheel(0, 120)
      await page.waitForFunction(() => window.pendingWheel)
      const pending = await page.evaluate(() => window.pendingWheel)
      assert.equal(pending.trusted, true)
      assert.equal(pending.wheels[0].center, 26)
      assert.equal(pending.wheels[0].selected, 25)
      assert.deepEqual(pending.changes, [])
      await frames(page)
      assertCentered(await state(page), config.initial, true, 'disabled unsettled native wheel')
      await page.waitForTimeout(750)
      assertCentered(await state(page), config.initial, true, 'disabled after settle delay')
      assert.deepEqual((await state(page)).changes, [])
      await page.evaluate(() => fixture.picker.destroy())
    }
  } finally { await page.close() }
})
