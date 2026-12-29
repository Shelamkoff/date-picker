import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

test('wheel and calendar Escape respect IME composition and canceled keyboard events', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { DatePicker, CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      const outcomes = []
      const press = (target, composing = false, keyCode = 0) => target.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true, isComposing: composing, keyCode,
      }))
      for (const Picker of [DatePicker, CalendarDatePicker]) {
        const picker = new Picker(host, { value: new Date(2026, 6, 14) })
        try {
          picker.open()
          const target = picker.element
          const composingAccepted = press(target, true)
          const imeAccepted = press(target, false, 229)
          const afterComposition = picker.isOpen
          host.addEventListener('keydown', event => event.preventDefault(), { once: true, capture: true })
          press(target)
          const afterCanceled = picker.isOpen
          const escapeAccepted = press(target)
          outcomes.push({ composingAccepted, imeAccepted, afterComposition, afterCanceled, escapeAccepted, closed: !picker.isOpen })
        } finally { picker.destroy() }
      }
      host.remove()
      return outcomes
    })
    const expected = { composingAccepted: true, imeAccepted: true, afterComposition: true, afterCanceled: true, escapeAccepted: false, closed: true }
    assert.deepEqual(result, [expected, expected])
  } finally { await page.close() }
})

test('editable inputs do not commit or discard drafts on canceled keyboard events', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      const changes = []
      const field = createDatePickerInput(host, { view: 'time', value: '09:30',
        onChange: (value, reason) => changes.push([value, reason]) })
      const press = (key, isComposing = false, keyCode = 0) => field.input.dispatchEvent(new KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true, isComposing, keyCode,
      }))
      const cancel = () => host.addEventListener('keydown', event => event.preventDefault(), { once: true, capture: true })
      const read = () => [field.value, field.input.value]
      try {
        field.input.value = '10:15'
        field.input.dispatchEvent(new Event('input', { bubbles: true }))
        cancel(); press('Enter')
        const afterCanceledEnter = read()
        press('Escape', true)
        const imeAccepted = [press('Enter', false, 229), press('Escape', false, 229)]
        const afterComposition = read()
        cancel(); press('Escape')
        const afterCanceledEscape = read()
        press('Enter')
        return { imeAccepted, afterCanceledEnter, afterComposition, afterCanceledEscape, committed: read(), changes }
      } finally { field.destroy(); host.remove() }
    })
    assert.deepEqual(result, {
      imeAccepted: [true, true], afterCanceledEnter: ['09:30', '10:15'], afterComposition: ['09:30', '10:15'],
      afterCanceledEscape: ['09:30', '10:15'], committed: ['10:15', '10:15'], changes: [['10:15', 'input']],
    })
  } finally { await page.close() }
})

async function mountTypingWheel(page, { kind = 'day', loop = false } = {}) {
  await page.evaluate(async ({ kind, loop }) => {
    window.typingPicker?.destroy()
    document.querySelector('#typing-wheel-host')?.remove()
    const { DatePicker, TimePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    host.id = 'typing-wheel-host'
    document.body.append(host)
    window.typingChanges = []
    window.typingKeys = []
    host.addEventListener('keydown', event => typingKeys.push([event.key, event.defaultPrevented, event.isTrusted]))
    window.typingPicker = kind === 'minutes'
      ? new TimePicker(host, { inline: true, loop, value: '09:45', minuteStep: 1,
        onChange: (value, reason) => typingChanges.push([value, reason]) })
      : new DatePicker(host, { inline: true, loop, locale: 'en-US', monthDisplay: 'long',
        value: new Date(2026, kind === 'month' ? 2 : 5, 25),
        ...(kind === 'bounded-day' ? { minDate: new Date(2026, 5, 10), maxDate: new Date(2026, 5, 30) } : {}),
        onChange: (value, reason) => typingChanges.push([value.toISOString(), reason]) })
  }, { kind, loop })
  const label = kind === 'minutes' ? 'Minutes' : kind === 'month' ? 'Month' : 'Day'
  const wheel = page.locator('#typing-wheel-host [role="listbox"][aria-label="' + label + '"]')
  await wheel.focus()
  await page.clock.runFor(64)
  return wheel
}

// Keep actual trusted key delivery and rendered geometry, but hold the
// existing 700ms commit window constant under slow test runners.
async function openTypingPage(page) {
  await page.clock.install({ time: new Date('2026-06-15T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-06-15T13:00:00Z'))
  await page.goto(url)
}

function typingWheelState(wheel) {
  return wheel.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const center = (bounds.top + bounds.bottom) / 2
    const distance = option => {
      const rect = option.getBoundingClientRect()
      return Math.abs((rect.top + rect.bottom) / 2 - center)
    }
    const nearest = [...element.querySelectorAll('.sdp-wheel__option')]
      .reduce((best, option) => distance(option) < distance(best) ? option : best)
    const value = typingPicker.value
    return {
      value: value instanceof Date ? value.toISOString() : value,
      centered: nearest.dataset.value,
      selected: element.querySelector('[aria-selected="true"]').dataset.value,
      active: element.ownerDocument.getElementById(element.getAttribute('aria-activedescendant')).dataset.value,
      buffer: element.dataset.input ?? null,
      changes: [...typingChanges],
      keys: [...typingKeys],
    }
  })
}

test('invalid direct wheel input discards its uncommitted visual preview', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await openTypingPage(page)
    for (const loop of [false, true]) for (const kind of ['day', 'minutes']) {
      const wheel = await mountTypingWheel(page, { kind, loop })
      const before = await typingWheelState(wheel)
      const digit = kind === 'day' ? '1' : '3'
      await page.keyboard.press(digit)
      await page.clock.runFor(20)
      const preview = await typingWheelState(wheel)
      assert.equal(preview.centered, digit)
      assert.equal(preview.buffer, digit)
      assert.equal(preview.value, before.value)
      assert.equal(preview.selected, before.selected)
      await page.keyboard.press('q')
      await page.clock.runFor(64)
      const after = await typingWheelState(wheel)
      assert.deepEqual(after, { ...before, keys: [[digit, true, true], ['q', false, true]] })
    }
  } finally { await page.close() }
})

test('localized wheel typing retains its buffer across modifier-only keys', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await openTypingPage(page)
    for (const loop of [false, true]) {
      const wheel = await mountTypingWheel(page, { kind: 'month', loop })
      await page.keyboard.press('j')
      await page.clock.runFor(20)
      await page.keyboard.press('Shift+U')
      await page.clock.runFor(20)
      await page.keyboard.press('l')
      await page.clock.runFor(64)
      const result = await typingWheelState(wheel)
      assert.deepEqual(result, {
        value: '2026-07-25T00:00:00.000Z', centered: '7', selected: '7', active: '7',
        buffer: null, changes: [['2026-07-25T00:00:00.000Z', 'select']],
        keys: [['j', true, true], ['Shift', false, true], ['U', true, true], ['l', true, true]],
      })
    }
  } finally { await page.close() }
})

test('wheel cancellation and commit keys retain their existing behavior', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await openTypingPage(page)
    for (const loop of [false, true]) {
      for (const key of ['Backspace', 'Delete', 'F2']) {
        const wheel = await mountTypingWheel(page, { loop })
        await page.keyboard.press('1')
        await page.clock.runFor(20)
        await page.keyboard.press(key)
        await page.clock.runFor(64)
        const result = await typingWheelState(wheel)
        assert.deepEqual(result, {
          value: '2026-06-25T00:00:00.000Z', centered: '25', selected: '25', active: '25',
          buffer: null, changes: [], keys: [['1', true, true], [key, key !== 'F2', true]],
        })
      }
      for (const key of ['Enter', 'Tab', 'Shift+Tab']) {
        const wheel = await mountTypingWheel(page, { loop })
        await page.keyboard.press('1')
        await page.clock.runFor(20)
        await page.keyboard.press(key)
        await page.clock.runFor(64)
        const result = await typingWheelState(wheel)
        assert.deepEqual(result, {
          value: '2026-06-01T00:00:00.000Z', centered: '1', selected: '1', active: '1',
          buffer: null, changes: [['2026-06-01T00:00:00.000Z', 'select']],
          keys: [['1', true, true], ...(key === 'Shift+Tab' ? [['Shift', false, true]] : []),
            [key === 'Enter' ? 'Enter' : 'Tab', key === 'Enter', true]],
        })
        assert.equal(await wheel.evaluate(element => element === element.ownerDocument.activeElement), key === 'Enter')
      }
    }
  } finally { await page.close() }
})

test('rejected input without a preview leaves pending wheel motion intact', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openTypingPage(page)
    const wheel = await mountTypingWheel(page)
    const pending = await wheel.evaluate(element => {
      const moved = !element.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }))
      const unhandled = element.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true }))
      return { moved, unhandled, settling: element.classList.contains('is-settling'), value: typingPicker.value.getDate() }
    })
    assert.deepEqual(pending, { moved: true, unhandled: true, settling: true, value: 25 })
    await page.clock.runFor(200)
    const result = await typingWheelState(wheel)
    assert.equal(result.value, '2026-06-26T00:00:00.000Z')
    assert.equal(result.centered, '26')
    assert.equal(result.selected, '26')
    assert.equal(result.active, '26')
    assert.deepEqual(result.changes, [['2026-06-26T00:00:00.000Z', 'select']])

    const bounded = await mountTypingWheel(page, { kind: 'bounded-day' })
    await page.keyboard.press('9')
    await page.clock.runFor(64)
    assert.deepEqual(await typingWheelState(bounded), {
      value: '2026-06-25T00:00:00.000Z', centered: '25', selected: '25', active: '25',
      buffer: null, changes: [], keys: [['9', false, true]],
    })
  } finally { await page.close() }
})
