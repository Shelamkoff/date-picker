import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function createFixture(page) {
  const location = new URL('calendar-tab-harness.html', url).href
  await page.route(location, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><body><button id="before">Before</button><div id="host" style="width:340px"></div><button id="outside">Outside</button></body>' }))
  await page.goto(location)
}

async function mount(page, root, mode, view = 'calendar') {
  await page.evaluate(async ({ root, mode, view }) => {
    const { CalendarDatePicker, DatePicker } = await import('./dist/index.js')
    const holder = document.querySelector('#host').appendChild(document.createElement('div'))
    const tree = root === 'closed' ? holder.attachShadow({ mode: 'closed' }) : holder
    if (root === 'closed') {
      const style = document.createElement('link'); style.rel = 'stylesheet'; style.href = './src/style.css'; tree.append(style)
      await new Promise(resolve => { style.onload = resolve })
    }
    const host = tree.appendChild(document.createElement('div'))
    const now = () => new Date(2026, 6, 12, 12)
    const initial = mode === 'range' ? { start: now(), end: null } : now()
    const changes = [], events = []
    const config = { value: initial, now, clearable: true, showToday: true,
      monthYearNavigation: true, mode, onChange: () => changes.push('callback') }
    const picker = view === 'wheel' ? new DatePicker(host, { value: now(), now, clearable: true }) : new CalendarDatePicker(host, config)
    host.addEventListener('date-picker-change', () => changes.push('event'))
    const active = () => root === 'closed' ? tree.activeElement : document.activeElement
    picker.element.addEventListener('focusout', event => events.push({ trusted: event.isTrusted,
      intended: event.relatedTarget?.className ?? null }))
    window.calendarTab = { holder, tree, picker, active, changes, events, initial: JSON.stringify(picker.value) }
    picker.open()
  }, { root, mode, view })
  await page.waitForFunction(view => window.calendarTab.active()?.classList.contains(view === 'wheel' ? 'sdp-wheel' : 'sdp-calendar__day'), view)
}

const settle = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))
const read = page => page.evaluate(() => {
  const { picker, active, changes, events, initial } = window.calendarTab
  const focus = active(), popover = picker.element.querySelector('.sdp-datepicker__popover')
  return { open: picker.isOpen, focus: focus?.className ?? null, inside: picker.element.contains(focus),
    hidden: popover.hidden, outside: document.activeElement?.id,
    initial: JSON.stringify(picker.value) === initial, changes: [...changes], events: [...events],
    preview: picker.element.querySelectorAll('.is-preview').length }
})

for (const root of ['light', 'closed']) for (const mode of ['single', 'range']) {
  test(`calendar popup trusted Tab traverses its internal controls (${root}, ${mode})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    try {
      await createFixture(page)
      for (const key of ['Tab', 'Shift+Tab']) {
        await mount(page, root, mode)
        try {
          const before = await read(page)
          assert.equal(before.open && before.inside, true)
          await page.keyboard.press(key)
          await settle(page)
          const current = await read(page)
          assert.equal(current.open && current.inside && !current.hidden, true, `${root} ${mode} ${key}: ${JSON.stringify(current)}`)
          assert.ok(current.focus.includes(key === 'Tab' ? 'sdp-calendar__action' : 'sdp-calendar__nav--next'))
          assert.ok(current.events.some(event => event.trusted && event.intended?.includes(key === 'Tab' ? 'sdp-calendar__action' : 'sdp-calendar__nav--next')))
          assert.equal(current.initial, true)
          assert.deepEqual(current.changes, [])
          assert.equal(current.preview, 0, 'leaving the date grid clears the pending range preview')
          if (key === 'Tab') {
            // Focus the last native control then use a genuine Tab departure.
            await page.evaluate(() => window.calendarTab.picker.element.querySelector('.sdp-calendar__footer .sdp-calendar__action:last-child').focus())
            await page.keyboard.press('Tab')
            await page.waitForFunction(() => !window.calendarTab.picker.isOpen)
            const outside = await read(page)
            assert.equal(outside.open, false)
            assert.equal(outside.outside, 'outside')
            assert.deepEqual(outside.changes, [])
          } else {
            await page.keyboard.press('Escape')
            await settle(page)
            const escaped = await read(page)
            assert.equal(escaped.open, false)
            assert.ok(escaped.focus.includes('sdp-datepicker__trigger'))
            assert.deepEqual(escaped.changes, [])
          }
        } finally { await page.evaluate(() => { window.calendarTab.picker.destroy(); window.calendarTab.holder.remove() }) }
      }
      // Wheel popup is the existing positive control for the same native
      // focus event order. Do not change its implementation or behavior.
      await mount(page, root, 'single', 'wheel')
      try {
        await page.keyboard.press('Tab'); await settle(page)
        assert.equal((await read(page)).open, true)
        await page.evaluate(() => document.querySelector('#outside').focus()); await page.waitForFunction(() => !window.calendarTab.picker.isOpen)
        assert.equal((await read(page)).open, false)
      } finally { await page.evaluate(() => { window.calendarTab.picker.destroy(); window.calendarTab.holder.remove() }) }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}

for (const root of ['light', 'closed']) {
  test(`calendar popup honors the actual focusout redirect (${root})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    try {
      await createFixture(page)
      for (const redirect of ['inside', 'outside']) {
        await mount(page, root, 'range')
        try {
          await page.evaluate(redirect => {
            const { picker, active } = window.calendarTab
            active().addEventListener('focusout', () => {
              const target = redirect === 'inside' ? picker.element.querySelector('.sdp-calendar__nav--previous') : document.querySelector('#outside')
              target.focus()
            }, { once: true })
          }, redirect)
          await page.keyboard.press('Tab'); await settle(page)
          if (redirect === 'outside') await page.waitForFunction(() => !window.calendarTab.picker.isOpen)
          const state = await read(page)
          assert.equal(state.open, redirect === 'inside')
          assert.equal(state.inside, redirect === 'inside')
          assert.ok(state.events.some(event => event.trusted && event.intended?.includes('sdp-calendar__action')))
          if (redirect === 'inside') assert.ok(state.focus.includes('sdp-calendar__nav--previous'))
          else assert.equal(state.outside, 'outside')
          assert.equal(state.initial, true)
          assert.deepEqual(state.changes, [])
        } finally { await page.evaluate(() => { window.calendarTab.picker.destroy(); window.calendarTab.holder.remove() }) }
      }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })

  test(`calendar focus checks are owned by their current popup lifetime (${root})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    try {
      await createFixture(page)
      for (const operation of ['focusin', 'reopen', 'disable-reopen', 'destroy', 'replacement', 'reenter-registration']) {
        await mount(page, root, 'single')
        try {
          const result = await page.evaluate(operation => {
            const { picker, active } = window.calendarTab
            const day = active(), outside = document.querySelector('#outside')
            const nativeSet = window.setTimeout, nativeClear = window.clearTimeout
            let nextId = 1000000000, reentered = false
            const pending = new Map(), created = [], cleared = []
            window.setTimeout = (callback, delay, ...args) => {
              if (delay !== 0) return nativeSet(callback, delay, ...args)
              const task = { id: ++nextId, callback }; pending.set(task.id, task); created.push(task)
              if (operation === 'reenter-registration' && !reentered) {
                reentered = true; picker.close(); picker.open()
              }
              return task.id
            }
            window.clearTimeout = id => {
              if (pending.delete(id)) { cleared.push(id); return }
              return nativeClear(id)
            }
            try {
              outside.focus()
              const old = created[0]
              if (!old) return { scheduled: false }
              switch (operation) {
                case 'focusin': day.focus(); break
                case 'reopen': picker.close(); picker.open(); break
                case 'disable-reopen': picker.update({ disabled: true }); picker.update({ disabled: false }); picker.open(); break
                case 'destroy': picker.destroy(); break
                case 'replacement': day.focus(); outside.focus(); break
              }
              const canceled = cleared.includes(old.id)
              // Deliver even the retired scheduler callback. It must not
              // close a newly reopened popup or consume a newer check.
              old.callback()
              const openAfterStale = picker.isOpen
              if (operation === 'replacement') {
                const fresh = created[1]
                pending.delete(fresh.id); fresh.callback()
              }
              return { scheduled: true, canceled, openAfterStale, openAfterFresh: picker.isOpen,
                pending: pending.size, registrations: created.length }
            } finally { window.setTimeout = nativeSet; window.clearTimeout = nativeClear }
          }, operation)
          assert.deepEqual(result, { scheduled: true, canceled: true, openAfterStale: operation !== 'destroy',
            openAfterFresh: operation !== 'destroy' && operation !== 'replacement', pending: 0,
            registrations: operation === 'replacement' ? 2 : 1 }, `${root} ${operation}`)
          await settle(page)
          assert.equal((await read(page)).open, result.openAfterFresh)
        } finally { await page.evaluate(() => { window.calendarTab.picker.destroy(); window.calendarTab.holder.remove() }) }
      }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}
