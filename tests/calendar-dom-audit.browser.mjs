import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser
let page
const errors = []

before(async () => {
  const launched = await launchTestBrowser()
  browser = launched.browser
  page = await browser.newPage({ viewport: { width: 1200, height: 900 }, timezoneId: 'UTC' })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(launched.url, { waitUntil: 'networkidle' })
})

after(async () => {
  try { assert.deepEqual(errors, [], 'calendar operations must not cause uncaught browser errors') }
  finally { await browser?.close() }
})

for (const mode of ['single', 'range']) {
  test(`calendar ${mode} respects a capture-canceled day click`, async () => {
    await page.evaluate(async mode => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const area = document.createElement('section')
      area.id = 'calendar-day-cancellation'
      const host = area.appendChild(document.createElement('div'))
      document.body.prepend(area)
      const start = new Date(2026, 6, 14)
      const days = value => value instanceof Date ? [value.getDate()]
        : value?.start ? [value.start.getDate(), ...(value.end ? [value.end.getDate()] : [])] : []
      const changes = []
      const picker = new CalendarDatePicker(host, {
        inline: true, mode, value: mode === 'single' ? start : { start, end: null },
        onChange: value => changes.push(days(value)),
      })
      const clicks = []
      area.addEventListener('click', event => event.preventDefault(), { once: true, capture: true })
      area.addEventListener('click', event => clicks.push({ trusted: event.isTrusted, canceled: event.defaultPrevented }))
      window.calendarDayCancellation = {
        read: () => ({
          value: days(picker.value), changes, clicks,
          destinationSelected: Array.from(host.querySelectorAll('[role="gridcell"]'))
            .find(cell => cell.textContent === '16')?.getAttribute('aria-selected'),
        }),
        destroy: () => { picker.destroy(); area.remove() },
      }
    }, mode)
    const read = () => page.evaluate(() => window.calendarDayCancellation.read())
    const day = page.locator('#calendar-day-cancellation .sdp-calendar__day').filter({ hasText: /^16$/ })
    try {
      await day.click()
      assert.deepEqual(await read(), {
        value: [14], changes: [], clicks: [{ trusted: true, canceled: true }], destinationSelected: 'false',
      })
      await day.click()
      const expected = mode === 'single' ? [16] : [14, 16]
      assert.deepEqual(await read(), {
        value: expected, changes: [expected], destinationSelected: 'true',
        clicks: [{ trusted: true, canceled: true }, { trusted: true, canceled: false }],
      })
    } finally {
      await page.evaluate(() => window.calendarDayCancellation.destroy())
    }
  })
}

for (const mode of ['single', 'range', 'multiple']) {
  test(`calendar ${mode} change event preserves the action value across a reentrant callback`, async () => {
    const result = await page.evaluate(async mode => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      const days = value => value instanceof Date ? [value.getDate()]
        : Array.isArray(value) ? value.map(date => date.getDate())
          : value?.start ? [value.start.getDate(), ...(value.end ? [value.end.getDate()] : [])] : []
      const makeValue = date => mode === 'single' ? date
        : mode === 'range' ? { start: date, end: null } : [date]
      const events = []
      host.addEventListener('date-picker-change', event => {
        events.push({ days: days(event.detail.value), mode: event.detail.mode, reason: event.detail.reason })
      })
      const picker = new CalendarDatePicker(host, {
        inline: true, mode, now: () => new Date(2026, 9, 9, 12),
        onChange(value) {
          const date = value instanceof Date ? value : Array.isArray(value) ? value[0] : value.start
          date.setDate(1)
          picker.setValue(makeValue(new Date(2026, 9, 20)))
        },
      })
      try {
        picker.selectToday()
        return { events, current: days(picker.value) }
      }
      finally { picker.destroy(); host.remove() }
    }, mode)
    assert.deepEqual(result, {
      events: [{ days: [9], mode, reason: 'today' }], current: [20],
    })
  })
}

test('updating calendar bounds keeps keyboard focus on an available day', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9), now: () => new Date(2026, 9, 9, 12),
    })
    try {
      picker.focus()
      picker.update({ minDate: new Date(2026, 9, 10) })
      return {
        day: host.querySelector('.sdp-calendar__day:focus')?.textContent ?? null,
        tabStops: host.querySelectorAll('.sdp-calendar__day[tabindex="0"]:not(:disabled)').length,
        value: picker.value,
      }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { day: '10', tabStops: 1, value: null })
})

test('Home and End stay in the current week when its first and last dates are disabled', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      inline: true,
      value: new Date(2026, 9, 14),
      weekStartsOn: 1,
      disabledDate: date => date.getDate() === 12 || date.getDate() === 18,
    })
    try {
      const middle = () => host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, 14)}"]`)
      const press = key => {
        const button = middle()
        button.focus()
        button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        return host.querySelector('.sdp-calendar__day:focus')?.dataset.dayOrdinal
      }
      return { home: press('Home'), end: press('End'), selectedDay: picker.value.getDate() }
    }
    finally { picker.destroy(); host.remove() }
  })
  const { civilDayNumber } = await import('../dist/index.js')
  assert.deepEqual(result, {
    home: String(civilDayNumber(2026, 10, 13)),
    end: String(civilDayNumber(2026, 10, 17)),
    selectedDay: 14,
  })
})

test('setting a date in a new month retains calendar focus and an open popup', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      value: new Date(2026, 9, 9), now: () => new Date(2026, 9, 9, 12),
    })
    try {
      picker.open()
      await Promise.resolve()
      picker.setValue(new Date(2027, 2, 15))
      await Promise.resolve()
      return {
        day: host.querySelector('.sdp-calendar__day:focus')?.textContent ?? null,
        month: picker.snapshot.month, open: picker.isOpen,
      }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { day: '15', month: 3, open: true })
})

test('a calendar with no available days retains focus on an enabled control', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9), now: () => new Date(2026, 9, 9, 12),
    })
    try {
      picker.focus()
      picker.update({ disabledDate: () => true })
      const focused = document.activeElement
      return { inside: host.contains(focused), enabled: focused?.disabled === false }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { inside: true, enabled: true })
})

for (const notify of ['callback', 'event']) {
  test(`calendar selection respects focus moved by a change ${notify}`, async () => {
    const result = await page.evaluate(async notify => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      const nextInput = document.createElement('input')
      document.body.append(host, nextInput)
      const picker = new CalendarDatePicker(host, {
        now: () => new Date(2026, 9, 9, 12),
        onChange: notify === 'callback' ? () => nextInput.focus() : null,
      })
      if (notify === 'event') host.addEventListener('date-picker-change', () => nextInput.focus())
      try {
        picker.open()
        await Promise.resolve()
        picker.selectToday()
        return { nextFocused: document.activeElement === nextInput, open: picker.isOpen }
      }
      finally { picker.destroy(); host.remove(); nextInput.remove() }
    }, notify)
    assert.deepEqual(result, { nextFocused: true, open: false })
  })
}

test('clearing from the trigger control leaves keyboard focus on the calendar trigger', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, { value: new Date(2026, 9, 9), clearable: true })
    try {
      const clear = host.querySelector('.sdp-datepicker__clear')
      clear.focus()
      clear.click()
      await new Promise(resolve => requestAnimationFrame(resolve))
      return { triggerFocused: document.activeElement === host.querySelector('.sdp-datepicker__trigger'), value: picker.value }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { triggerFocused: true, value: null })
})

test('range and multiple calendars expose their multi-selection semantics', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    return ['single', 'range', 'multiple'].map(mode => {
      const host = document.createElement('div')
      document.body.append(host)
      const picker = new CalendarDatePicker(host, { inline: true, mode })
      try { return { mode, multiple: host.querySelector('[role="grid"]').getAttribute('aria-multiselectable') } }
      finally { picker.destroy(); host.remove() }
    })
  })
  assert.deepEqual(result, [
    { mode: 'single', multiple: 'false' },
    { mode: 'range', multiple: 'true' },
    { mode: 'multiple', multiple: 'true' },
  ])
})

test('the calendar trigger accessible name includes its current displayed value', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      value: new Date(2026, 9, 9), pickerLabel: 'Delivery date',
      formatValue: value => value ? `Day ${value.getDate()}` : '',
    })
    try {
      const label = host.querySelector('.sdp-datepicker__trigger').getAttribute('aria-label')
      return { purpose: label?.includes('Delivery date'), value: label?.includes('Day 9') }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { purpose: true, value: true })
})

test('destroying during popup rendering does not attach global listeners afterward', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const subscriptions = new Map()
    const restores = []
    for (const target of [document, window]) {
      const add = target.addEventListener
      const remove = target.removeEventListener
      const listeners = new Map()
      subscriptions.set(target, listeners)
      target.addEventListener = function (type, listener, options) {
        const entries = listeners.get(type) ?? new Set()
        entries.add(listener)
        listeners.set(type, entries)
        return add.call(this, type, listener, options)
      }
      target.removeEventListener = function (type, listener, options) {
        listeners.get(type)?.delete(listener)
        return remove.call(this, type, listener, options)
      }
      restores.push(() => {
        target.addEventListener = add
        target.removeEventListener = remove
        for (const [type, entries] of listeners) {
          for (const listener of entries) {
            remove.call(target, type, listener, true)
            remove.call(target, type, listener, false)
          }
        }
      })
    }
    let dispose = false
    const picker = new CalendarDatePicker(host, {
      formatValue() { if (dispose) picker.destroy(); return '' },
    })
    try {
      dispose = true
      picker.open()
      const globalListeners = [...subscriptions.values()].reduce((total, listeners) =>
        total + [...listeners.values()].reduce((count, entries) => count + entries.size, 0), 0)
      return { globalListeners, mounted: host.childElementCount }
    }
    finally { picker.destroy(); restores.forEach(restore => restore()); host.remove() }
  })
  assert.deepEqual(result, { globalListeners: 0, mounted: 0 })
})

test('the calendar announces month changes without announcing every day navigation', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, { inline: true, value: new Date(2026, 9, 9) })
    const title = host.querySelector('.sdp-calendar__title')
    let announcements = 0
    const observer = new MutationObserver(records => { announcements += records.length })
    observer.observe(title, { childList: true, characterData: true, subtree: true })
    try {
      picker.focus()
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await Promise.resolve()
      const dayAnnouncements = announcements
      picker.navigate(1)
      await Promise.resolve()
      return {
        live: title.getAttribute('aria-live'), atomic: title.getAttribute('aria-atomic'),
        dayAnnouncements, monthAnnouncements: announcements - dayAnnouncements,
      }
    }
    finally { observer.disconnect(); picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { live: 'polite', atomic: 'true', dayAnnouncements: 0, monthAnnouncements: 1 })
})

test('a failing calendar formatter rejects an update without committing constraints or view options', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9), weekStartsOn: 1, pickerLabel: 'Original label',
    })
    try {
      const previousMarkup = host.innerHTML
      let rejected = false
      try {
        picker.update({
          minDate: new Date(2026, 9, 15), value: new Date(2026, 9, 16), weekStartsOn: 0,
          pickerLabel: 'Changed label', formatValue: () => { throw new Error('formatter failed') },
        })
      }
      catch (error) { rejected = error.message === 'formatter failed' }
      const unchanged = host.innerHTML === previousMarkup
      const value = picker.value.getDate()
      const weekStartsOn = picker.snapshot.weekStartsOn
      let recovered = true
      try { picker.setValue(new Date(2026, 9, 10)) }
      catch { recovered = false }
      return { rejected, unchanged, value, weekStartsOn, recovered }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { rejected: true, unchanged: true, value: 9, weekStartsOn: 1, recovered: true })
})

test('a failing calendar formatter leaves setValue and its visible month unchanged', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9),
      formatValue(value) {
        if (value?.getDate() === 20) throw new Error('unformattable date')
        return value ? `Day ${value.getDate()}` : ''
      },
    })
    try {
      const previousMarkup = host.innerHTML
      let rejected = false
      try { picker.setValue(new Date(2027, 2, 20)) }
      catch (error) { rejected = error.message === 'unformattable date' }
      return { rejected, unchanged: host.innerHTML === previousMarkup, value: picker.value.getDate(), month: picker.snapshot.month }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { rejected: true, unchanged: true, value: 9, month: 10 })
})

test('a nested setValue wins over a stale calendar formatter update', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, { inline: true, value: new Date(2026, 9, 9) })
    let nested = false
    try {
      picker.update({
        value: new Date(2026, 9, 15),
        formatValue(value) {
          if (!nested) { nested = true; picker.setValue(new Date(2026, 9, 16)) }
          return value ? `Day ${value.getDate()}` : ''
        },
      })
      return {
        value: picker.value.getDate(),
        visibleValue: host.querySelector('.sdp-datepicker__value').textContent.includes('16'),
      }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { value: 16, visibleValue: true })
})

test('calendar formatter arguments cannot mutate the selection used by its controls', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      mode: 'multiple', value: [new Date(2026, 9, 9)], clearable: true,
      formatValue(value) { value.length = 0; return 'Selected dates' },
    })
    try { return { values: picker.value.length, clearVisible: !host.querySelector('.sdp-datepicker__clear').hidden } }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { values: 1, clearVisible: true })
})

for (const action of ['selectToday', 'clear', 'navigate']) {
  test(`a failing formatter rolls back calendar ${action}`, async () => {
    const result = await page.evaluate(async action => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      let fail = false
      const notifications = []
      const picker = new CalendarDatePicker(host, {
        inline: true, value: new Date(2026, 9, 9), now: () => new Date(2026, 9, 10, 12),
        formatValue(value) { if (fail) throw new Error('render failed'); return value ? `Day ${value.getDate()}` : '' },
        onChange() { notifications.push('callback') },
      })
      host.addEventListener('date-picker-change', () => notifications.push('event'))
      try {
        const markup = host.innerHTML
        fail = true
        let rejected = false
        try { picker[action](1) }
        catch (error) { rejected = error.message === 'render failed' }
        return {
          rejected, value: picker.value?.getDate() ?? null, month: picker.snapshot.month,
          unchanged: host.innerHTML === markup, notifications,
        }
      }
      finally { picker.destroy(); host.remove() }
    }, action)
    assert.deepEqual(result, { rejected: true, value: 9, month: 10, unchanged: true, notifications: [] })
  })
}

test('a formatter catching a failed nested update does not cancel a valid outer setValue', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let nested = false
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9),
      formatValue(value) {
        if (nested) {
          try { picker.update({ minDate: new Date(NaN) }) }
          catch { /* A rejected nested transaction does not supersede this value. */ }
        }
        return value ? `Day ${value.getDate()}` : ''
      },
    })
    try {
      nested = true
      picker.setValue(new Date(2026, 9, 16))
      return { value: picker.value.getDate(), text: host.querySelector('.sdp-datepicker__value').textContent }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { value: 16, text: 'Day 16' })
})

test('setting the same range with a formatter preserves the pending hover preview', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      inline: true, mode: 'range', value: { start: new Date(2026, 9, 15), end: null },
      formatValue: value => value.start ? `From ${value.start.getDate()}` : '',
    })
    try {
      const target = host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, 18)}"]`)
      target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      const preview = () => [...host.querySelectorAll('.sdp-calendar__day.is-preview')].map(day => day.textContent)
      const before = preview()
      picker.setValue(picker.value)
      return { before, after: preview() }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { before: ['15', '16', '17', '18'], after: ['15', '16', '17', '18'] })
})

test('a successful formatted calendar click notifies each change channel exactly once', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const notifications = []
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9),
      formatValue: value => value ? `Day ${value.getDate()}` : '',
      onChange(value) { notifications.push(['callback', value.getDate()]) },
    })
    host.addEventListener('date-picker-change', event => notifications.push(['event', event.detail.value.getDate()]))
    try {
      host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, 16)}"]`).click()
      return { value: picker.value.getDate(), text: host.querySelector('.sdp-datepicker__value').textContent, notifications }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { value: 16, text: 'Day 16', notifications: [['callback', 16], ['event', 16]] })
})

test('a no-op navigation inside a formatter does not cancel its outer calendar value', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let nested = false
    let navigated = null
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9),
      formatValue(value) {
        if (nested) navigated = picker.navigate(0)
        return value ? `Day ${value.getDate()}` : ''
      },
    })
    try {
      nested = true
      picker.setValue(new Date(2026, 9, 16))
      return { value: picker.value.getDate(), text: host.querySelector('.sdp-datepicker__value').textContent, navigated }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { value: 16, text: 'Day 16', navigated: false })
})

for (const [action, successfulReads] of [['clear', 0], ['setValue', 1], ['navigate', 1], ['update', 1], ['selectToday', 2]]) {
  test(`a clock failure during calendar ${action} preserves its value, month, and view`, async () => {
    const result = await page.evaluate(async ({ action, successfulReads }) => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      let remainingReads = Infinity
      const notifications = []
      const now = () => {
        if (remainingReads-- <= 0) throw new Error('clock unavailable')
        return new Date(2026, 9, 10, 12)
      }
      const picker = new CalendarDatePicker(host, {
        inline: true, value: new Date(2026, 9, 9), weekStartsOn: 1, pickerLabel: 'Original label',
        ...(action === 'update' ? {} : { now }),
        onChange() { notifications.push('callback') },
      })
      host.addEventListener('date-picker-change', () => notifications.push('event'))
      try {
        const markup = host.innerHTML
        // A clock can fail after model validation succeeds but before the
        // controls and visible month have been prepared for the same action.
        remainingReads = successfulReads
        let error = null
        try {
          if (action === 'setValue') picker.setValue(new Date(2027, 2, 20))
          else if (action === 'navigate') picker.navigate(1)
          else if (action === 'update') picker.update({
            minDate: new Date(2027, 2, 1), value: new Date(2027, 2, 20),
            weekStartsOn: 0, pickerLabel: 'Changed label', now,
          })
          else picker[action]()
        }
        catch (caught) { error = caught.message }
        remainingReads = Infinity
        const after = {
          error, value: picker.value?.getDate() ?? null, month: picker.snapshot.month,
          weekStartsOn: picker.snapshot.weekStartsOn, unchanged: host.innerHTML === markup,
          notifications: [...notifications],
        }
        let recovered = false
        try { picker.setValue(new Date(2026, 9, 10)); recovered = picker.value?.getDate() === 10 }
        catch { /* Rejected updates must also leave the original constraints usable. */ }
        return { ...after, recovered }
      }
      finally { picker.destroy(); host.remove() }
    }, { action, successfulReads })
    assert.deepEqual(result, {
      error: 'clock unavailable', value: 9, month: 10, weekStartsOn: 1,
      unchanged: true, notifications: [], recovered: true,
    })
  })
}

for (const action of ['clear', 'setValue', 'navigate', 'update']) {
  test(`a predicate failure for Today outside the viewed month rolls back calendar ${action}`, async () => {
    const result = await page.evaluate(async action => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      let fail = false
      const notifications = []
      const today = new Date()
      const year = today.getFullYear() - 1
      const picker = new CalendarDatePicker(host, {
        inline: true, value: new Date(year, 9, 9), weekStartsOn: 1, pickerLabel: 'Original label',
        disabledDate(date) {
          if (fail && date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
            throw new Error('today rule unavailable')
          }
          return false
        },
        onChange() { notifications.push('callback') },
      })
      host.addEventListener('date-picker-change', () => notifications.push('event'))
      try {
        const markup = host.innerHTML
        fail = true
        let error = null
        try {
          if (action === 'setValue') picker.setValue(new Date(year, 9, 20))
          else if (action === 'navigate') picker.navigate(1)
          else if (action === 'update') picker.update({
            minDate: new Date(year, 9, 15), value: new Date(year, 9, 20),
            weekStartsOn: 0, pickerLabel: 'Changed label',
          })
          else picker.clear()
        }
        catch (caught) { error = caught.message }
        const after = {
          error, value: picker.value?.getDate() ?? null, month: picker.snapshot.month,
          weekStartsOn: picker.snapshot.weekStartsOn, unchanged: host.innerHTML === markup,
          notifications: [...notifications],
        }
        // Removing a broken callback must not replay it while staging options.
        picker.update({ disabledDate: null })
        let recovered = false
        try { picker.setValue(new Date(year, 9, 10)); recovered = picker.value?.getDate() === 10 }
        catch { /* Original bounds must survive the rejected update. */ }
        return { ...after, recovered }
      }
      finally { picker.destroy(); host.remove() }
    }, action)
    assert.deepEqual(result, {
      error: 'today rule unavailable', value: 9, month: 10, weekStartsOn: 1,
      unchanged: true, notifications: [], recovered: true,
    })
  })
}

test('hiding Today skips its predicate until explicitly requested', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let inspectedToday = 0
    const picker = new CalendarDatePicker(host, {
      inline: true,
      showToday: false,
      value: new Date(2026, 9, 14),
      now: () => new Date(2027, 0, 12, 12),
      disabledDate: date => {
        if (date.getFullYear() === 2027 && date.getMonth() === 0 && date.getDate() === 12) {
          inspectedToday += 1
        }
        return false
      },
    })
    try {
      const duringInitialRender = inspectedToday
      picker.selectToday()
      return {
        duringInitialRender,
        selected: [picker.value.getFullYear(), picker.value.getMonth() + 1, picker.value.getDate()],
      }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { duringInitialRender: 0, selected: [2027, 1, 12] })
})

test('navigating with a changed predicate preserves the existing calendar selection', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let blocked = false
    const notifications = []
    const picker = new CalendarDatePicker(host, {
      inline: true, value: new Date(2026, 9, 9),
      disabledDate: date => blocked && date.getFullYear() === 2026 && date.getMonth() === 9 && date.getDate() === 9,
      onChange() { notifications.push('callback') },
    })
    host.addEventListener('date-picker-change', () => notifications.push('event'))
    try {
      blocked = true
      const navigated = picker.navigate(1)
      return { navigated, value: picker.value?.getDate() ?? null, month: picker.snapshot.month, notifications }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { navigated: true, value: 9, month: 11, notifications: [] })
})

test('toggling a multiple date with a changed predicate preserves other selected dates', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let blocked = false
    const notifications = []
    const picker = new CalendarDatePicker(host, {
      inline: true, mode: 'multiple', value: [new Date(2026, 9, 9), new Date(2026, 9, 10)],
      disabledDate: date => blocked && date.getFullYear() === 2026 && date.getMonth() === 9 && date.getDate() === 9,
      onChange(value) { notifications.push(['callback', value.map(date => date.getDate())]) },
    })
    host.addEventListener('date-picker-change', event => notifications.push(['event', event.detail.value.map(date => date.getDate())]))
    try {
      blocked = true
      host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, 10)}"]`).click()
      return { value: picker.value.map(date => date.getDate()), notifications }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { value: [9], notifications: [['callback', [9]], ['event', [9]]] })
})

test('a rejected range hover remains absent when a changed predicate later allows it', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let blocked = true
    const picker = new CalendarDatePicker(host, {
      inline: true, mode: 'range', value: { start: new Date(2026, 9, 15), end: null },
      disabledDate: date => blocked && date.getFullYear() === 2026 && date.getMonth() === 9 && date.getDate() === 16,
    })
    try {
      const preview = () => [...host.querySelectorAll('.sdp-calendar__day.is-preview')].map(day => day.textContent)
      host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, 18)}"]`)
        .dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      const before = preview()
      blocked = false
      picker.navigate(1)
      picker.navigate(-1)
      return { before, after: preview(), start: picker.value.start.getDate(), end: picker.value.end }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { before: [], after: [], start: 15, end: null })
})

test('moving onto a disabled day removes the pending range preview', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new CalendarDatePicker(host, {
      inline: true, mode: 'range', value: { start: new Date(2026, 9, 15), end: null },
      disabledDate: date => date.getDate() === 19,
    })
    try {
      const moveTo = day => host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, day)}"]`)
        .dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      const preview = () => [...host.querySelectorAll('.sdp-calendar__day.is-preview')].map(day => day.textContent)
      moveTo(18)
      const before = preview()
      moveTo(19)
      return { before, after: preview(), end: picker.value.end }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { before: ['15', '16', '17', '18'], after: [], end: null })
})


test('calendar mode stays immutable during a change callback and a valid nested update still works', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const events = []
    let rejected = false
    host.addEventListener('date-picker-change', ({ detail }) => {
      events.push({ mode: detail.mode, reason: detail.reason, day: detail.value.getDate() })
    })
    const picker = new CalendarDatePicker(host, {
      mode: 'single', inline: true, now: () => new Date(2026, 9, 9, 12),
      onChange(value) {
        value.setDate(1)
        try {
          picker.update({ mode: 'multiple', value: [new Date(2026, 9, 20)] })
        } catch (error) {
          rejected = error instanceof RangeError && /selection mode/.test(error.message)
        }
        picker.setValue(new Date(2026, 9, 20))
      },
    })
    try {
      picker.selectToday()
      return { rejected, events, mode: picker.mode, day: picker.value.getDate() }
    } finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, {
    rejected: true, events: [{ mode: 'single', reason: 'today', day: 9 }],
    mode: 'single', day: 20,
  })
})

test('a failed second month keeps the prior preview in both the grid and the model', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const failure = new Error('November unavailable')
    let failing = false, reported = false
    const capture = event => {
      if (event.error === failure) { reported = true; event.preventDefault() }
    }
    const picker = new CalendarDatePicker(host, {
      inline: true, mode: 'range', months: 2, value: { start: new Date(2026, 9, 15), end: null },
      disabledDate(date) {
        if (failing && date.getMonth() === 10 && date.getDate() === 20) throw failure
        return false
      },
    })
    window.addEventListener('error', capture)
    try {
      const hover = day => host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, day)}"]`)
        .dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      const read = () => ({
        grid: [...host.querySelectorAll('.sdp-calendar__day.is-preview')].map(day => Number(day.textContent)),
        model: picker.snapshot.days.filter(day => day.preview).map(day => day.day),
      })
      hover(16)
      failing = true
      hover(18)
      failing = false
      const retained = read()
      hover(18)
      return { reported, retained, recovered: read() }
    }
    finally { window.removeEventListener('error', capture); picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, {
    reported: true,
    retained: { grid: [15, 16], model: [15, 16] },
    recovered: { grid: [15, 16, 17, 18], model: [15, 16, 17, 18] },
  })
})

test('closing a range popup clears its preview without evaluating unavailable dates', async () => {
  const result = await page.evaluate(async () => {
    const { CalendarDatePicker, civilDayNumber } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let failing = false
    const picker = new CalendarDatePicker(host, {
      mode: 'range', value: { start: new Date(2026, 9, 15), end: null },
      disabledDate() {
        if (failing) throw new Error('calendar unavailable')
        return false
      },
    })
    try {
      picker.open()
      await Promise.resolve()
      host.querySelector(`[data-day-ordinal="${civilDayNumber(2026, 10, 16)}"]`)
        .dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      const preview = host.querySelectorAll('.sdp-calendar__day.is-preview').length
      failing = true
      picker.close()
      failing = false
      return { preview, open: picker.isOpen, expanded: host.querySelector('.sdp-datepicker__trigger').getAttribute('aria-expanded'),
        pending: picker.snapshot.days.some(day => day.preview) }
    }
    finally { failing = false; picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, { preview: 2, open: false, expanded: 'false', pending: false })
})
