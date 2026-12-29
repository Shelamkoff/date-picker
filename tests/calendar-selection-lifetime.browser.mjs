import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function fixture(page) {
  const location = new URL('calendar-selection-lifetime-harness.html', url).href
  await page.route(location, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="host" style="width:340px"></div><input id="outside" aria-label="Outside" style="position:fixed;top:15px;right:15px">' }))
  await page.goto(location)
}

async function mount(page, scenario) {
  await page.evaluate(async ({ root = 'light', mode = 'single', notify = 'callback', policy = 'reopen', closed = false }) => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const holder = document.querySelector('#host').appendChild(document.createElement('div'))
    const tree = root === 'closed' ? holder.attachShadow({ mode: 'closed' }) : holder
    if (root === 'closed') {
      const css = document.createElement('link')
      css.rel = 'stylesheet'; css.href = './src/style.css'
      const loaded = new Promise((resolve, reject) => { css.onload = resolve; css.onerror = reject })
      tree.append(css); await loaded
    }
    const host = tree.appendChild(document.createElement('div'))
    const date = day => new Date(2026, 6, day, 12)
    const days = value => value instanceof Date ? [value.getDate()]
      : Array.isArray(value) ? value.map(day => day.getDate())
      : value?.start ? [value.start.getDate(), ...(value.end ? [value.end.getDate()] : [])] : []
    const selected = mode === 'single' ? date(12) : mode === 'range'
      ? { start: policy === 'pendingRange' ? null : date(12), end: null } : [date(12)]
    const changes = [], events = [], inside = [], clicks = [], keys = []
    let picker, handled = false
    const active = () => root === 'closed' ? tree.activeElement : document.activeElement
    const presentation = () => ({
      open: picker.isOpen, hidden: picker.element.querySelector('.sdp-datepicker__popover').hidden,
      expanded: picker.element.querySelector('.sdp-datepicker__trigger').getAttribute('aria-expanded'),
    })
    const action = () => {
      if (handled) return
      handled = true
      if (policy === 'reopen') { picker.close(); picker.open() }
      if (policy === 'openClosed') picker.open()
      if (policy === 'setValue') picker.setValue(date(20))
      if (policy === 'update') picker.update({ value: date(20), pickerLabel: 'Updated calendar' })
      if (policy === 'closeOutside') { picker.close(); document.querySelector('#outside').focus() }
      if (policy === 'disableReopen') {
        picker.update({ disabled: true }); picker.update({ disabled: false }); picker.open()
      }
      if (policy === 'destroy') picker.destroy()
      inside.push(presentation())
    }
    picker = new CalendarDatePicker(host, {
      mode, value: selected, now: () => date(14), clearable: true,
      ...(policy === 'multipleDefault' ? {} : { closeOnSelect: policy !== 'noAutoClose' }),
      onChange(value, reason) {
        changes.push([days(value), reason])
        if (notify === 'callback') action()
      },
    })
    host.addEventListener('date-picker-change', event => {
      events.push([days(event.detail.value), event.detail.reason])
      if (notify === 'event') action()
    })
    host.addEventListener('click', event => clicks.push(event.isTrusted), true)
    host.addEventListener('keydown', event => keys.push({ key: event.key, trusted: event.isTrusted }), true)
    window.selectionLifetime = { picker, holder, host, active, days, presentation, changes, events, inside, clicks, keys,
      ordinal: civilDayNumber(2026, 7, 14) }
    if (!closed) picker.open()
  }, scenario)
  if (!scenario.closed) {
    await page.waitForFunction(() => window.selectionLifetime.active()?.classList.contains('sdp-calendar__day'))
  }
}

async function activateSelection(page, action, keyboard = false) {
  const point = await page.evaluate(({ action, keyboard }) => {
    const { picker, ordinal } = window.selectionLifetime
    const target = action === 'day' ? picker.element.querySelector(`[data-day-ordinal="${ordinal}"]`)
      : picker.element.querySelector('.sdp-calendar__footer .sdp-calendar__action')
    if (keyboard) { target.focus(); return null }
    const rect = target.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }, { action, keyboard })
  if (keyboard) await page.keyboard.press('Enter')
  else await page.mouse.click(point.x, point.y)
}

// Wait for focus transfer and scheduled popup positioning/focus checks.
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const read = page => page.evaluate(() => {
  const { picker, active, days, presentation, changes, events, inside, clicks, keys } = window.selectionLifetime
  const focus = active()
  return { ...presentation(), value: days(picker.value), mounted: picker.element.isConnected,
    focusInside: picker.element.contains(focus), focusTrigger: focus === picker.element.querySelector('.sdp-datepicker__trigger'),
    outside: document.activeElement?.id === 'outside', changes: [...changes], events: [...events], inside: [...inside], clicks: [...clicks], keys: [...keys] }
})
const cleanup = page => page.evaluate(() => { window.selectionLifetime.picker.destroy(); window.selectionLifetime.holder.remove() })
const opened = { open: true, hidden: false, expanded: 'true' }

for (const root of ['light', 'closed']) for (const notify of ['callback', 'event']) {
  const keyboard = root === 'closed'
  test(`calendar trusted ${keyboard ? 'keyboard' : 'pointer'} selection keeps the newly reopened popup (${root}, ${notify})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      await fixture(page)
      for (const mode of ['single', 'range', 'multiple']) for (const action of ['day', 'today']) {
        await mount(page, { root, mode, notify })
        try {
          await activateSelection(page, action, keyboard)
          await settle(page)
          const state = await read(page)
          const label = `${root}/${notify}/${mode}/${action}`
          const value = mode === 'single' ? [14] : [12, 14]
          const notification = [[value, action === 'day' ? 'select' : 'today']]
          assert.deepEqual(state.inside, [opened], label + ': host actually opened the next session')
          assert.deepEqual({ open: state.open, hidden: state.hidden, expanded: state.expanded }, opened, label)
          assert.deepEqual({ value: state.value, changes: state.changes, events: state.events },
            { value, changes: notification, events: notification }, label)
          // Calendar day Enter delegates to button.click(); the incoming key
          // is trusted even though its delegated click is not. Today uses
          // native button activation. Pointer cases require a trusted click.
          assert.deepEqual(state.keys, keyboard ? [{ key: 'Enter', trusted: true }] : [], label)
          assert.deepEqual(state.clicks, [!keyboard || action === 'today'], label)
          assert.equal(state.focusInside && !state.focusTrigger, true, label + ': newly opened session owns calendar focus')
          await page.keyboard.press('Escape')
          await settle(page)
          const escaped = await read(page)
          assert.equal(escaped.open, false, label + ': new popup remains dismissible')
          assert.equal(escaped.focusTrigger, true, label + ': native dismissal restores focus')
          assert.deepEqual(escaped.changes, notification)
          assert.deepEqual(escaped.events, notification)
        } finally { await cleanup(page) }
      }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}

test('public Today selection while closed cannot close the popup opened by its notification', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC' })
  try {
    await fixture(page)
    for (const notify of ['callback', 'event']) {
      await mount(page, { notify, policy: 'openClosed', closed: true })
      try {
        await page.evaluate(() => window.selectionLifetime.picker.selectToday())
        await settle(page)
        const state = await read(page)
        assert.deepEqual(state.inside, [opened])
        assert.deepEqual({ open: state.open, hidden: state.hidden, expanded: state.expanded }, opened)
        assert.deepEqual(state.value, [14])
        assert.equal(state.focusInside && !state.focusTrigger, true)
        assert.deepEqual(state.changes, [[[14], 'today']])
        assert.deepEqual(state.events, [[[14], 'today']])
        assert.deepEqual(state.clicks, [])
        await page.locator('#outside').click()
        await settle(page)
        const dismissed = await read(page)
        assert.equal(dismissed.open, false)
        assert.equal(dismissed.outside, true)
      } finally { await cleanup(page) }
    }
  } finally { await page.close() }
})

test('calendar selection closes the same lifetime, respects host focus and preserves explicit range/multiple policies', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await fixture(page)
    for (const [policy, mode, staysOpen, value] of [
      ['normal', 'single', false, [14]], ['setValue', 'single', false, [20]], ['update', 'single', false, [20]],
      ['closeOutside', 'single', false, [14]], ['disableReopen', 'single', true, [14]], ['destroy', 'single', false, [14]],
      ['pendingRange', 'range', true, [14]], ['multipleDefault', 'multiple', true, [12, 14]], ['noAutoClose', 'single', true, [14]],
    ]) {
      await mount(page, { policy, mode })
      try {
        await activateSelection(page, 'day')
        await settle(page)
        const state = await read(page)
        assert.equal(state.open, staysOpen, policy)
        assert.deepEqual(state.value, value, policy)
        assert.equal(state.mounted, policy !== 'destroy', policy)
        assert.equal(state.outside, policy === 'closeOutside', policy)
        const notification = [[mode === 'multiple' ? [12, 14] : [14], 'select']]
        assert.deepEqual(state.changes, notification, policy)
        assert.deepEqual(state.events, notification, policy)
        assert.deepEqual(state.clicks, [true], policy)
        if (staysOpen) assert.equal(state.focusInside && !state.focusTrigger, true, policy)
        else if (['normal', 'setValue', 'update'].includes(policy)) assert.equal(state.focusTrigger, true, policy)
      } finally { await cleanup(page) }
    }
    assert.deepEqual(errors, [])
  } finally { await page.close() }
})
