import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function openPage(page) {
  const fixture = new URL('./generated-id-fixture.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="fixture"></div>' }))
  await page.goto(fixture)
}

test('direct wheel generated associations do not resolve preexisting host IDs', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    await page.evaluate(async () => {
      const { DatePicker } = await import('./dist/index.js')
      const fixture = document.querySelector('#fixture')
      fixture.innerHTML = '<div id="app-label">Appointment</div><div id="app-description">Choose a date</div>'
        + '<div id="sdp-value-1">Previous period</div><div id="sdp-popover-1">Unrelated popup</div>'
        + '<div id="sdp-wheel-1-option-0-24" role="option">Unrelated option</div><div id="picker"></div>'
      window.picker = new DatePicker(document.querySelector('#picker'), {
        value: new Date(2026, 6, 25), locale: 'en-US', triggerId: 'app-trigger',
        ariaLabelledby: 'app-label', ariaDescribedby: 'app-description',
      })
    })
    const trigger = page.locator('#app-trigger')
    assert.match(await trigger.ariaSnapshot(), /button "Appointment 07\/25\/2026"/)
    await trigger.click()
    const state = await page.evaluate(() => {
      const trigger = document.querySelector('#app-trigger')
      const root = picker.element
      const day = root.querySelector('[aria-label="Day"]')
      const target = document.getElementById(day.getAttribute('aria-activedescendant'))
      return {
        panel: document.getElementById(trigger.getAttribute('aria-controls')) === root.querySelector('[role=dialog]'),
        label: document.getElementById(trigger.getAttribute('aria-labelledby').split(' ').at(-1)) === root.querySelector('.sdp-datepicker__value'),
        active: day.contains(target) && target.getAttribute('aria-selected') === 'true' && Number(target.dataset.value) === 25,
        host: ['sdp-value-1', 'sdp-popover-1', 'sdp-wheel-1-option-0-24'].map(id => document.getElementById(id).textContent),
        counts: ['sdp-value-1', 'sdp-popover-1', 'sdp-wheel-1-option-0-24'].map(id => document.querySelectorAll(`[id="${id}"]`).length),
        description: trigger.getAttribute('aria-describedby'),
      }
    })
    assert.deepEqual(state, { panel: true, label: true, active: true,
      host: ['Previous period', 'Unrelated popup', 'Unrelated option'], counts: [1, 1, 1], description: 'app-description' })
    await page.getByRole('listbox', { name: 'Day' }).press('ArrowDown')
    assert.equal(await page.evaluate(() => picker.value.toISOString()), '2026-07-26T00:00:00.000Z')
    assert.match(await trigger.ariaSnapshot(), /button "Appointment 07\/26\/2026"/)
  } finally { await page.close() }
})

test('calendar popup and month/year caption avoid each existing ID in their group', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      document.querySelector('#fixture').innerHTML = '<div id="sdp-calendar-1-period">Unrelated period</div>'
        + '<div id="sdp-calendar-2">Unrelated calendar</div><div id="picker"></div>'
      window.picker = new CalendarDatePicker(document.querySelector('#picker'), {
        value: new Date(2026, 6, 25), locale: 'en-US', monthYearNavigation: true,
      })
    })
    const trigger = page.locator('#picker .sdp-datepicker__trigger')
    await trigger.click()
    const caption = page.locator('#picker .sdp-calendar__caption')
    const state = await page.evaluate(() => {
      const root = picker.element
      const trigger = root.querySelector('.sdp-datepicker__trigger')
      const caption = root.querySelector('.sdp-calendar__caption')
      return {
        panel: document.getElementById(trigger.getAttribute('aria-controls')) === root.querySelector('[role=dialog]'),
        period: document.getElementById(caption.getAttribute('aria-controls')) === root.querySelector('.sdp-calendar__jump'),
        count: ['sdp-calendar-1-period', 'sdp-calendar-2'].map(id => document.querySelectorAll(`[id="${id}"]`).length),
      }
    })
    assert.deepEqual(state, { panel: true, period: true, count: [1, 1] })
    await caption.click()
    await page.getByRole('button', { name: 'August', exact: true }).click()
    assert.equal(await page.evaluate(() => picker.snapshot.month), 8)
    assert.equal(await page.evaluate(() => picker.value.toISOString()), '2026-07-25T00:00:00.000Z')
  } finally { await page.close() }
})

for (const mode of ['open', 'closed']) for (const view of ['wheel', 'calendar', 'time', 'period']) {
  test(`editable ${view} allocates panel and nested generated targets in its ${mode} shadow owner tree`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await openPage(page)
      const result = await page.evaluate(async ({ mode, view }) => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const root = document.querySelector('#fixture').attachShadow({ mode })
        // Pre-existing host IDs may already occur in the shadow tree, even
        // though the editable widget prepares its child before mounting it.
        const existing = ['sdp-date-input-panel-1', 'sdp-value-1', 'sdp-popover-1', 'sdp-calendar-1', 'sdp-calendar-1-period',
          ...Array.from({ length: 5 }, (_, i) => `sdp-wheel-${i + 1}-option-0-0`)]
        for (const id of existing) {
          const el = document.createElement('span'); el.id = id; el.textContent = id; root.append(el)
        }
        const fieldHost = document.createElement('div'); root.append(fieldHost)
        const value = view === 'time' ? '09:30' : view === 'period' ? '2026-07' : new Date(2026, 6, 25)
        const field = createDatePickerInput(fieldHost, { view, value, label: 'Appointment',
          options: view === 'period' ? { view: 'wheel' } : view === 'calendar' ? { monthYearNavigation: true } : {} })
        field.open()
        const dialog = field.element.querySelector('.sdp-date-input__panel')
        const controls = [...field.element.querySelectorAll('[aria-controls]')]
        const descendants = [...field.element.querySelectorAll('[aria-activedescendant]')]
        const allGeneratedIds = [...field.element.querySelectorAll('[id]')].map(el => el.id)
        const snapshot = {
          panel: root.getElementById(field.input.getAttribute('aria-controls')) === dialog,
          controls: controls.every(el => field.element.contains(root.getElementById(el.getAttribute('aria-controls')))),
          descendants: descendants.every(el => el.contains(root.getElementById(el.getAttribute('aria-activedescendant')))),
          noCollisions: allGeneratedIds.every(id => root.querySelectorAll(`[id="${id}"]`).length === 1),
          hostUnchanged: existing.every(id => root.querySelectorAll(`[id="${id}"]`).length === 1 && root.getElementById(id).textContent === id),
          hasChildren: view === 'calendar' ? controls.length >= 3 : descendants.length > 0,
          open: field.input.getAttribute('aria-expanded'),
        }
        field.destroy()
        return { ...snapshot, destroyed: fieldHost.childElementCount === 0 && existing.every(id => root.getElementById(id)?.textContent === id) }
      }, { mode, view })
      assert.deepEqual(result, { panel: true, controls: true, descendants: true, noCollisions: true, hostUnchanged: true, hasChildren: true, open: 'true', destroyed: true })
    } finally { await page.close() }
  })
}

for (const detached of ['element', 'fragment']) {
  test(`generated targets avoid IDs in a detached ${detached} and its prospective document`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await openPage(page)
      const result = await page.evaluate(async detached => {
        const { DatePicker } = await import('./dist/index.js')
        const root = detached === 'fragment' ? document.createDocumentFragment() : document.createElement('section')
        if (detached === 'element') root.id = 'sdp-value-1'
        else { const value = document.createElement('div'); value.id = 'sdp-value-1'; root.append(value) }
        const existing = document.createElement('div'); existing.id = 'sdp-popover-2'; root.append(existing)
        const documentCollision = document.createElement('div'); documentCollision.id = 'sdp-value-3'; document.body.append(documentCollision)
        const host = document.createElement('div'); root.append(host)
        const picker = new DatePicker(host, { value: new Date(2026, 6, 25), triggerId: 'app-trigger' })
        const localIds = [...picker.element.querySelectorAll('[id]')].map(element => element.id)
        document.querySelector('#fixture').append(root)
        const trigger = picker.element.querySelector('.sdp-datepicker__trigger')
        const matches = localIds.every(id => document.querySelectorAll(`[id="${id}"]`).length === 1)
        const correct = document.getElementById(trigger.getAttribute('aria-controls')) === picker.element.querySelector('[role=dialog]')
        picker.destroy()
        return { matches, correct, preserved: document.getElementById('sdp-popover-2') === existing && document.getElementById('sdp-value-3') === documentCollision }
      }, detached)
      assert.deepEqual(result, { matches: true, correct: true, preserved: true })
    } finally { await page.close() }
  })
}

test('cyclic wheel targets stay unique through reopening, runtime limits, and independent package copies', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    const entry = new URL('./dist/index.js', url).href
    await page.evaluate(() => {
      document.querySelector('#fixture').innerHTML = '<div id="sdp-wheel-1-option-1-24">Existing option</div>'
        + '<div id="sdp-value-1">Existing value</div><div id="one"></div><div id="two"></div><iframe></iframe>'
    })
    const [main, second] = page.frames()
    for (const [frame, host] of [[main, 'one'], [second, 'two']]) {
      await frame.evaluate(async ({ entry, host }) => {
        const { DatePicker } = await import(entry)
        const doc = window.parent.document
        const node = doc.getElementById(host)
        node.picker = new DatePicker(node, { value: new window.parent.Date(2026, 6, 25), locale: 'en-US', loop: true })
      }, { entry, host })
    }
    for (const id of ['one', 'two']) {
      const trigger = page.locator(`#${id} .sdp-datepicker__trigger`)
      await trigger.click()
      const wheel = page.locator(`#${id} [role=listbox][aria-label=Day]`)
      await wheel.press('ArrowDown')
      const before = await wheel.evaluate(element => {
        const selected = element.ownerDocument.getElementById(element.getAttribute('aria-activedescendant'))
        return { owner: element.contains(selected), selected: selected.dataset.value, unique: element.ownerDocument.querySelectorAll(`[id="${selected.id}"]`).length }
      })
      assert.deepEqual(before, { owner: true, selected: '26', unique: 1 })
      await page.evaluate(id => {
        const picker = document.getElementById(id).picker
        picker.update({ loop: false, minDate: new Date(2026, 6, 20), maxDate: new Date(2026, 6, 28) })
        picker.close(); picker.open()
      }, id)
      await wheel.press('End')
      assert.equal(await page.evaluate(id => document.getElementById(id).picker.value.toISOString(), id), '2026-07-28T00:00:00.000Z')
      const after = await wheel.evaluate(element => {
        const current = element.ownerDocument.getElementById(element.getAttribute('aria-activedescendant'))
        return { owner: element.contains(current), selected: current.dataset.value, unique: element.ownerDocument.querySelectorAll(`[id="${current.id}"]`).length }
      })
      assert.deepEqual(after, { owner: true, selected: '28', unique: 1 })
      await page.evaluate(id => document.getElementById(id).picker.close(), id)
    }
    assert.deepEqual(await page.evaluate(() => {
      const ids = [...document.querySelectorAll('[id]')].map(element => element.id)
      return { unique: new Set(ids).size === ids.length, option: document.getElementById('sdp-wheel-1-option-1-24').textContent,
        value: document.getElementById('sdp-value-1').textContent }
    }), { unique: true, option: 'Existing option', value: 'Existing value' })
  } finally { await page.close() }
})
