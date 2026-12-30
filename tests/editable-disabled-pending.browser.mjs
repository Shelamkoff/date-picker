import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const families = {
  date: { label: 'Month', key: 'a', selected: '7', preview: '8', value: '2026-07-25T00:00:00.000Z', text: '2026-07-25', next: '2026-08-25T00:00:00.000Z', nextText: '2026-08-25' },
  time: { label: 'Minutes', key: '1', selected: '45', preview: '1', value: '09:45', text: '09:45', next: '09:01', nextText: '09:01' },
  period: { label: 'Month', key: 'a', selected: '7', preview: '8', value: '2026-07', text: '2026-07', next: '2026-08', nextText: '2026-08' },
}

async function openPage(page) {
  const fixture = new URL('./editable-disabled-pending.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="./src/style.css"><form id="form"><fieldset id="fieldset"><legend id="legend">Legend</legend><div id="host" style="width:340px"></div></fieldset></form><button id="after" style="position:fixed;top:15px;right:15px">After</button>' }))
  await page.clock.install({ time: new Date('2026-07-25T09:45:00Z') })
  await page.clock.pauseAt(new Date('2026-07-25T09:46:00Z'))
  await page.goto(fixture)
}

async function mount(page, family, { inline = true, loop = false, mode = 'fieldset' } = {}) {
  await page.evaluate(async ({ family, inline, loop, mode }) => {
    window.fixture?.field.destroy(); window.fixture?.release()
    const { createDatePickerInput } = await import('./dist/index.js')
    const fieldset = document.querySelector('#fieldset'), host = document.querySelector('#host')
    fieldset.disabled = false
    ;(mode === 'legend' ? document.querySelector('#legend') : fieldset).append(host)
    const changes = [], events = []
    const printable = value => value instanceof Date ? value.toISOString() : value
    const eventListener = event => events.push([printable(event.detail.value), event.detail.reason])
    host.addEventListener('date-picker-change', eventListener)
    const value = family === 'date' ? new Date(2026, 6, 25) : family === 'time' ? '09:45' : '2026-07'
    const options = family === 'date' ? { inline, loop, locale: 'fr-FR', monthDisplay: 'long' }
      : family === 'time' ? { inline, loop, minTime: '09:00', maxTime: '09:59' }
      : { inline, loop, view: 'wheel', locale: 'fr-FR', min: '2026-01', max: '2026-12' }
    const field = createDatePickerInput(host, { view: family === 'date' ? 'wheel' : family, value, options, format: 'iso', name: 'selection',
      onChange: (value, reason) => changes.push([printable(value), reason]) })
    window.fixture = { field, changes, events, printable, release: () => host.removeEventListener('date-picker-change', eventListener) }
    if (!inline) field.open()
  }, { family, inline, loop, mode })
  const wheel = page.getByRole('listbox', { name: families[family].label, exact: true })
  await wheel.focus(); await page.clock.runFor(64)
  return wheel
}

function state(wheel) {
  return wheel.evaluate(element => {
    const { field, changes, events, printable } = fixture
    const bounds = element.getBoundingClientRect()
    const center = (bounds.top + bounds.bottom) / 2
    const distance = option => { const rect = option.getBoundingClientRect(); return Math.abs((rect.top + rect.bottom) / 2 - center) }
    const nearest = [...element.querySelectorAll('.sdp-wheel__option')].reduce((best, option) => distance(option) < distance(best) ? option : best)
    const selected = element.querySelector('[aria-selected=true]')
    const active = element.getRootNode().getElementById(element.getAttribute('aria-activedescendant'))
    return {
      value: printable(field.value), text: field.input.value, form: new FormData(document.querySelector('#form')).get('selection'),
      selected: selected?.dataset.value, active: active?.dataset.value, centered: nearest?.dataset.value,
      distance: distance(nearest), buffer: element.getAttribute('data-input'), changes: [...changes], events: [...events],
      focused: element === document.activeElement,
    }
  })
}

async function disable(page, mode) {
  return page.evaluate(mode => {
    if (mode === 'disabled') fixture.field.input.disabled = true
    else if (mode === 'readonly') fixture.field.input.readOnly = true
    else if (mode !== 'enabled') document.querySelector('#fieldset').disabled = true
    return { disabled: fixture.field.input.matches(':disabled'), readonly: fixture.field.input.readOnly }
  }, mode)
}

async function typePreview(page, wheel, family) {
  await page.keyboard.press(families[family].key); await page.clock.runFor(35)
  const preview = await state(wheel)
  const known = families[family]
  assert.equal(preview.value, known.value)
  assert.equal(preview.text, known.text)
  assert.equal(preview.selected, known.selected)
  assert.equal(preview.active, known.preview)
  assert.equal(preview.centered, known.preview)
  assert.equal(preview.buffer, known.key)
  assert.deepEqual(preview.changes, [])
  assert.deepEqual(preview.events, [])
}

test('a changed native month preview cannot commit through Tab after its fieldset becomes disabled', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    const wheel = await mount(page, 'date')
    await typePreview(page, wheel, 'date')
    assert.deepEqual(await disable(page, 'fieldset'), { disabled: true, readonly: false })
    await page.keyboard.press('Tab'); await page.clock.runFor(64)
    const result = await state(wheel)
    assert.deepEqual(result, { value: families.date.value, text: families.date.text, form: null,
      selected: '7', active: '7', centered: '7', distance: 0, buffer: null, changes: [], events: [], focused: false })
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Year')
  } finally { await page.close() }
})

for (const reducedMotion of ['reduce', 'no-preference']) {
  test(`in-progress native wheel selection retires when field becomes disabled ${reducedMotion === 'reduce' ? 'before settle timeout' : 'during animated snap'}`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion })
    try {
      await openPage(page)
      for (const loop of [false, true]) {
        const wheel = await mount(page, 'date', { loop })
        await wheel.hover(); await page.mouse.wheel(0, 120)
        // In the animated case, the 90ms settle timer has fired but the
        // snap still has work left. In reduced motion, disable before it.
        await page.clock.runFor(reducedMotion === 'reduce' ? 32 : 112)
        const pending = await state(wheel)
        assert.equal(pending.value, families.date.value)
        assert.equal(pending.selected, '7')
        assert.equal(pending.centered, '8')
        assert.deepEqual(pending.changes, [])
        assert.deepEqual(await disable(page, 'fieldset'), { disabled: true, readonly: false })
        await page.clock.runFor(800)
        const retired = await state(wheel)
        assert.deepEqual(retired, { value: families.date.value, text: families.date.text, form: null,
          selected: '7', active: '7', centered: '7', distance: 0, buffer: null, changes: [], events: [], focused: true })
        await page.evaluate(() => { document.querySelector('#fieldset').disabled = false })
        await page.mouse.wheel(0, 120); await page.clock.runFor(800)
        const accepted = await state(wheel)
        assert.equal(accepted.value, families.date.next)
        assert.equal(accepted.selected, '8')
        assert.equal(accepted.centered, '8')
        assert.deepEqual(accepted.changes, [[families.date.next, 'select']])
        assert.deepEqual(accepted.events, accepted.changes)
      }
    } finally { await page.close() }
  })
}

for (const family of Object.keys(families)) {
  test(`${family} retires pending changed typing at effective disabled or readonly commit, retaining native focus and first-legend eligibility`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await openPage(page)
      for (const loop of [false, true]) for (const [mode, completion] of [
        ['disabled', 'Tab'], ['fieldset', 'blur'], ['fieldset', 'timer'],
        ['readonly', 'Tab'], ['readonly', 'timer'], ['legend', 'Tab'], ['enabled', 'timer'],
      ]) {
        const wheel = await mount(page, family, { loop, mode })
        await typePreview(page, wheel, family)
        const native = await disable(page, mode)
        assert.deepEqual(native, { disabled: mode === 'disabled' || mode === 'fieldset', readonly: mode === 'readonly' })
        if (completion === 'timer') await page.clock.runFor(750)
        else if (completion === 'Tab') await page.keyboard.press('Tab')
        else await page.locator('#after').click()
        await page.clock.runFor(64)
        const result = await state(wheel)
        const known = families[family], allowed = mode === 'legend' || mode === 'enabled'
        const expectedValue = allowed ? known.next : known.value
        const expectedText = allowed ? known.nextText : known.text
        const expectedOption = allowed ? known.preview : known.selected
        const expectedChanges = allowed ? [[known.next, 'select']] : []
        const message = `${family}/${loop}/${mode}/${completion}`
        assert.equal(result.value, expectedValue, message)
        assert.equal(result.text, expectedText, message)
        assert.equal(result.form, native.disabled ? null : expectedText, message)
        assert.equal(result.selected, expectedOption, message)
        assert.equal(result.active, expectedOption, message)
        assert.equal(result.centered, expectedOption, message)
        assert.ok(result.distance <= 0.5, message)
        assert.equal(result.buffer, null, message)
        assert.deepEqual(result.changes, expectedChanges, message)
        assert.deepEqual(result.events, expectedChanges, message)
        assert.equal(result.focused, completion === 'timer', message)
        // Re-enable without reusing the retired input buffer. New explicit
        // selection works once, and does not replay the older gesture.
        await page.evaluate(() => {
          fixture.field.input.disabled = false; fixture.field.input.readOnly = false
          document.querySelector('#fieldset').disabled = false
        })
        if (!allowed) {
          await wheel.focus(); await page.keyboard.press(known.key); await page.keyboard.press('Enter')
          await page.clock.runFor(64)
        }
        const accepted = await state(wheel)
        assert.equal(accepted.value, known.next, message)
        assert.equal(accepted.centered, known.preview, message)
        assert.equal(accepted.form, known.nextText, message)
        assert.deepEqual(accepted.changes, [[known.next, 'select']], message)
        assert.deepEqual(accepted.events, accepted.changes, message)
      }
    } finally { await page.close() }
  })
}

test('a newer explicit programmatic value while disabled supersedes the old pending wheel preview', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const [family, value, text, part] of [['date', '2026-09-25T00:00:00.000Z', '2026-09-25', '9'], ['time', '09:30', '09:30', '30'], ['period', '2026-09', '2026-09', '9']]) {
      const wheel = await mount(page, family, { loop: true })
      await typePreview(page, wheel, family)
      await disable(page, 'fieldset')
      await page.evaluate(({ family, value }) => { fixture.field.value = family === 'date' ? new Date(value) : value }, { family, value })
      await page.clock.runFor(800)
      const result = await state(wheel)
      assert.deepEqual(result, { value, text, form: null, selected: part, active: part, centered: part,
        distance: 0, buffer: null, changes: [], events: [], focused: true })
      await page.evaluate(() => { document.querySelector('#fieldset').disabled = false })
      assert.equal((await state(wheel)).form, text)
      await wheel.press('ArrowDown'); await page.clock.runFor(64)
      const after = await state(wheel)
      assert.notEqual(after.value, value)
      assert.equal(after.changes.length, 1)
      assert.deepEqual(after.events, after.changes)
    }
  } finally { await page.close() }
})

test('disabled pending typing cannot change a floating editable panel during outside blur or reopening', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const family of Object.keys(families)) {
      const wheel = await mount(page, family, { inline: false, loop: true })
      await typePreview(page, wheel, family)
      await disable(page, 'fieldset')
      await page.locator('#after').click(); await page.clock.runFor(64)
      const result = await page.evaluate(() => ({ value: fixture.printable(fixture.field.value), text: fixture.field.input.value,
        expanded: fixture.field.input.getAttribute('aria-expanded'), changes: fixture.changes, events: fixture.events,
        focus: document.activeElement.id }))
      assert.deepEqual(result, { value: families[family].value, text: families[family].text, expanded: 'false', changes: [], events: [], focus: 'after' })
      await page.evaluate(() => { document.querySelector('#fieldset').disabled = false; fixture.field.open() })
      await wheel.focus(); await page.clock.runFor(64)
      const reopened = await state(wheel)
      assert.equal(reopened.centered, families[family].selected)
      assert.equal(reopened.active, families[family].selected)
      assert.equal(reopened.buffer, null)
      await page.keyboard.press(families[family].key); await page.keyboard.press('Enter'); await page.clock.runFor(64)
      const accepted = await state(wheel)
      assert.equal(accepted.value, families[family].next)
      assert.deepEqual(accepted.changes, [[families[family].next, 'select']])
      assert.deepEqual(accepted.events, accepted.changes)
    }
  } finally { await page.close() }
})

test('native touch scroll settles back to the committed wheel position when disabled', async t => {
  if (process.env.BROWSER && process.env.BROWSER !== 'chromium') {
    t.skip('Trusted native touchscreen pan injection uses Chromium CDP')
    return
  }
  const page = await browser.newPage({ timezoneId: 'UTC', hasTouch: true, reducedMotion: 'reduce' })
  try {
    await openPage(page)
    const client = await page.context().newCDPSession(page)
    for (const loop of [false, true]) {
      const wheel = await mount(page, 'date', { loop })
      await wheel.evaluate(element => {
        fixture.scrolls = []
        element.addEventListener('scroll', event => fixture.scrolls.push([event.isTrusted, element.scrollTop]))
      })
      async function pan() {
        const pos = await wheel.evaluate(element => {
          const box = element.getBoundingClientRect()
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 + 30 }
        })
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...pos, id: 1 }] })
        for (let step = 1; step <= 5; step++) {
          await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pos.x, y: pos.y - step * 12, id: 1 }] })
          await page.waitForTimeout(30); await page.clock.runFor(7)
        }
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await page.waitForTimeout(20); await page.clock.runFor(20)
      }
      await pan()
      const pending = await state(wheel)
      assert.equal(pending.value, families.date.value)
      assert.equal(pending.selected, '7')
      assert.equal(pending.centered, '8')
      assert.ok(await page.evaluate(() => fixture.scrolls.length > 0 && fixture.scrolls.every(([trusted]) => trusted)))
      await disable(page, 'fieldset')
      await page.clock.runFor(800); await page.waitForTimeout(150); await page.clock.runFor(100)
      const retired = await state(wheel)
      assert.equal(retired.value, families.date.value)
      assert.equal(retired.selected, '7')
      assert.equal(retired.active, '7')
      assert.equal(retired.centered, '7')
      assert.ok(retired.distance <= 0.5)
      assert.deepEqual(retired.changes, [])
      assert.deepEqual(retired.events, [])
      await page.evaluate(() => { document.querySelector('#fieldset').disabled = false })
      await pan(); await page.clock.runFor(800); await page.waitForTimeout(150); await page.clock.runFor(100)
      const accepted = await state(wheel)
      assert.equal(accepted.value, families.date.next)
      assert.equal(accepted.centered, '8')
      assert.deepEqual(accepted.changes, [[families.date.next, 'select']])
      assert.deepEqual(accepted.events, accepted.changes)
    }
  } finally { await page.close() }
})

for (const family of Object.keys(families)) for (const gesture of ['typing', 'scroll']) {
  for (const close of ['binding', 'native']) {
    test(`disabled floating ${family} retires pending ${gesture} across synchronous ${close} close/reopen`, async t => {
      const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
      try {
        await openPage(page)
        if (close === 'native' && !await page.evaluate(() => typeof HTMLElement.prototype.hidePopover === 'function')) {
          t.skip('Native popover API is unavailable')
          return
        }
        const known = families[family]
        for (const loop of [false, true]) for (const mode of ['fieldset', 'disabled', 'readonly']) {
          const wheel = await mount(page, family, { inline: false, loop })
          if (gesture === 'typing') await typePreview(page, wheel, family)
          else {
            const box = await wheel.boundingBox()
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
            await page.mouse.wheel(0, 120)
            await page.clock.runFor(16)
            const pending = await state(wheel)
            assert.equal(pending.value, known.value)
            assert.equal(pending.selected, known.selected)
            assert.notEqual(pending.centered, known.selected)
            assert.deepEqual(pending.changes, [])
            assert.deepEqual(pending.events, [])
          }
          // No native blur or old timer is required to run before a host
          // reverses the disabled state and opens a new floating lifetime.
          const immediate = await page.evaluate(({ close, mode }) => {
            const fieldset = document.querySelector('#fieldset'), { field } = fixture
            const panel = field.element.querySelector('.sdp-date-input__panel')
            const wheel = panel.querySelector('.sdp-wheel.is-typing') ?? panel.querySelector('[aria-activedescendant]')
            if (mode === 'fieldset') fieldset.disabled = true
            else if (mode === 'disabled') field.input.disabled = true
            else field.input.readOnly = true
            const disabled = field.input.matches(':disabled') || field.input.readOnly
            if (close === 'native') panel.hidePopover()
            else field.close()
            const buffer = wheel?.getAttribute('data-input') ?? null
            fieldset.disabled = false
            field.input.disabled = false
            field.input.readOnly = false
            field.open()
            return { disabled, buffer, expanded: field.input.getAttribute('aria-expanded'), value: fixture.printable(field.value),
              changes: [...fixture.changes], events: [...fixture.events] }
          }, { close, mode })
          assert.deepEqual(immediate, { disabled: true, buffer: null, expanded: 'true', value: known.value, changes: [], events: [] },
            family + ' ' + gesture + ' ' + close + ' ' + mode + ' ' + loop)
          await wheel.focus()
          await page.clock.runFor(1000)
          assert.deepEqual(await state(wheel), { value: known.value, text: known.text, form: known.text,
            selected: known.selected, active: known.selected, centered: known.selected, distance: 0,
            buffer: null, changes: [], events: [], focused: true })
          await page.keyboard.press(known.key)
          await page.keyboard.press('Enter')
          await page.clock.runFor(64)
          const accepted = await state(wheel)
          assert.equal(accepted.value, known.next)
          assert.deepEqual(accepted.changes, [[known.next, 'select']])
          assert.deepEqual(accepted.events, accepted.changes)
        }
      } finally { await page.close() }
    })
  }
}

test('explicit value assignment while a disabled floating picker is closed survives reopening', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    for (const family of Object.keys(families)) {
      const wheel = await mount(page, family, { inline: false, loop: true })
      await typePreview(page, wheel, family)
      const next = families[family].next
      await page.evaluate(({ family, next }) => {
        const fieldset = document.querySelector('#fieldset'), { field } = fixture
        fieldset.disabled = true
        field.close()
        field.value = family === 'date' ? new Date(next) : next
        fieldset.disabled = false
        field.open()
      }, { family, next })
      await wheel.focus()
      await page.clock.runFor(1000)
      const result = await state(wheel)
      assert.equal(result.value, next)
      assert.equal(result.text, families[family].nextText)
      assert.equal(result.form, families[family].nextText)
      assert.equal(result.centered, result.selected)
      assert.equal(result.active, result.selected)
      assert.equal(result.buffer, null)
      assert.deepEqual(result.changes, [])
      assert.deepEqual(result.events, [])
    }
  } finally { await page.close() }
})

test('native touch wheel pan cannot survive a disabled floating close/reopen', async t => {
  if (process.env.BROWSER && process.env.BROWSER !== 'chromium') {
    t.skip('Trusted native touchscreen pan injection uses Chromium CDP')
    return
  }
  const page = await browser.newPage({ timezoneId: 'UTC', hasTouch: true, reducedMotion: 'reduce' })
  try {
    await openPage(page)
    const client = await page.context().newCDPSession(page)
    for (const loop of [false, true]) {
      const wheel = await mount(page, 'date', { inline: false, loop })
      await wheel.evaluate(element => {
        fixture.scrolls = []
        element.addEventListener('scroll', event => fixture.scrolls.push([event.isTrusted, element.scrollTop]))
      })
      const pos = await wheel.evaluate(element => {
        const box = element.getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 + 30 }
      })
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...pos, id: 1 }] })
      for (let step = 1; step <= 5; step++) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pos.x, y: pos.y - step * 12, id: 1 }] })
        await page.waitForTimeout(30); await page.clock.runFor(7)
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(20); await page.clock.runFor(20)
      const pending = await state(wheel)
      assert.equal(pending.value, families.date.value)
      assert.equal(pending.selected, '7')
      assert.equal(pending.centered, '8')
      assert.ok(await page.evaluate(() => fixture.scrolls.length > 0 && fixture.scrolls.every(([trusted]) => trusted)))
      await page.evaluate(loop => {
        const fieldset = document.querySelector('#fieldset'), { field } = fixture
        fieldset.disabled = true
        if (loop) field.element.querySelector('.sdp-date-input__panel').hidePopover()
        else field.close()
        fieldset.disabled = false
        field.open()
      }, loop)
      await wheel.focus()
      await page.clock.runFor(800); await page.waitForTimeout(150); await page.clock.runFor(100)
      assert.deepEqual(await state(wheel), { value: families.date.value, text: families.date.text, form: families.date.text,
        selected: '7', active: '7', centered: '7', distance: 0, buffer: null, changes: [], events: [], focused: true })
    }
  } finally { await page.close() }
})

test('fallback floating panel retires pending wheel input when disabled and closed', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await page.addInitScript(() => {
      Object.defineProperty(HTMLElement.prototype, 'showPopover', { value: undefined, configurable: true })
    })
    await openPage(page)
    const wheel = await mount(page, 'time', { inline: false, loop: true })
    await typePreview(page, wheel, 'time')
    await page.evaluate(() => {
      const { field } = fixture
      field.input.disabled = true
      field.close()
      field.input.disabled = false
      field.open()
    })
    await wheel.focus()
    await page.clock.runFor(1000)
    assert.deepEqual(await state(wheel), { value: families.time.value, text: families.time.text, form: families.time.text,
      selected: '45', active: '45', centered: '45', distance: 0, buffer: null, changes: [], events: [], focused: true })
  } finally { await page.close() }
})
