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

async function mountTypingWheel(page, { kind = 'day', loop = false, inline = true } = {}) {
  await page.evaluate(async ({ kind, loop, inline }) => {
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
      ? new TimePicker(host, { inline, loop, value: '09:45', minuteStep: 1,
        onChange: (value, reason) => typingChanges.push([value, reason]) })
      : new DatePicker(host, { inline, loop, locale: 'en-US', monthDisplay: 'long',
        value: new Date(2026, kind === 'month' ? 2 : 5, 25),
        ...(kind === 'bounded-day' ? { minDate: new Date(2026, 5, 10), maxDate: new Date(2026, 5, 30) } : {}),
        onChange: (value, reason) => typingChanges.push([value.toISOString(), reason]) })
    if (!inline) typingPicker.open()
  }, { kind, loop, inline })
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

async function mountLocalizedMonth(page, { locale = 'en-US', monthDisplay = 'long', loop = false, custom = false, bounded = false, period = false } = {}) {
  await page.evaluate(async ({ locale, monthDisplay, loop, custom, bounded, period }) => {
    window.typingPicker?.destroy()
    document.querySelector('#typing-wheel-host')?.remove()
    const { DatePicker, createPeriodPicker } = await import('./dist/index.js')
    const host = document.body.appendChild(document.createElement('div'))
    host.id = 'typing-wheel-host'
    window.typingChanges = []
    window.typingKeys = []
    host.addEventListener('keydown', event => typingKeys.push([event.key, event.defaultPrevented, event.isTrusted]))
    window.typingPicker = period
      ? createPeriodPicker(host, { view: 'wheel', precision: 'month', locale, loop, value: '2026-06',
        onChange: (value, reason) => typingChanges.push([value, reason]) })
      : new DatePicker(host, { inline: true, locale, monthDisplay, loop, value: new Date(2026, 5, 25),
        ...(custom ? { formatMonth: month => 'Month ' + month } : {}),
        ...(bounded ? { minDate: new Date(2026, 4, 1), maxDate: new Date(2026, 6, 31) } : {}),
        onChange: (value, reason) => typingChanges.push([value.toISOString(), reason]) })
  }, { locale, monthDisplay, loop, custom, bounded, period })
  const wheel = page.locator('#typing-wheel-host [role="listbox"][aria-label="Month"]')
  await wheel.focus()
  await page.clock.runFor(64)
  return wheel
}

async function pressLocalizedDigit(page, wheel, key, cdp) {
  if (cdp) {
    // Playwright's US key map cannot press arbitrary localized characters.
    // Chromium CDP supplies real trusted keydown/keyup; the other engines
    // use their native DOM event dispatch with the same Unicode key value.
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key })
  } else {
    await wheel.evaluate((element, key) => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }, key)
  }
  await page.clock.runFor(20)
}

test('direct numeric month typing accepts locale digits independently of displayed names', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', locale: 'en-US' })
  try {
    await openTypingPage(page)
    const cdp = (process.env.BROWSER ?? 'chromium') === 'chromium' ? await page.context().newCDPSession(page) : null
    for (const locale of ['ar-EG-u-nu-arab', 'fa-IR-u-nu-arabext', 'bn-BD-u-nu-beng', 'en-US-u-nu-deva']) {
      const digits = await page.evaluate(locale => new Intl.NumberFormat(locale, { useGrouping: false }).format(12), locale)
      for (const monthDisplay of ['long', 'short', 'narrow', 'numeric', '2-digit']) {
        for (const loop of [false, true]) {
          const wheel = await mountLocalizedMonth(page, { locale, monthDisplay, loop })
          const before = await typingWheelState(wheel)
          await pressLocalizedDigit(page, wheel, Array.from(digits)[0], cdp)
          const preview = await typingWheelState(wheel)
          assert.equal(preview.value, before.value, locale + ' / ' + monthDisplay)
          assert.equal(preview.selected, '6')
          assert.equal(preview.buffer, Array.from(digits)[0])
          await pressLocalizedDigit(page, wheel, Array.from(digits)[1], cdp)
          await page.keyboard.press('Enter')
          await page.clock.runFor(64)
          assert.deepEqual(await typingWheelState(wheel), {
            value: '2026-12-25T00:00:00.000Z', centered: '12', selected: '12', active: '12', buffer: null,
            changes: [['2026-12-25T00:00:00.000Z', 'select']],
            keys: [...Array.from(digits, key => [key, true, Boolean(cdp)]), ['Enter', true, true]],
          }, locale + ' / ' + monthDisplay + ' / ' + loop)
        }
      }
    }
  } finally { await page.close() }
})

test('localized month aliases follow runtime locale even when custom labels do not change', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', locale: 'en-US' })
  try {
    await openTypingPage(page)
    const cdp = (process.env.BROWSER ?? 'chromium') === 'chromium' ? await page.context().newCDPSession(page) : null
    const locale = 'ar-EG-u-nu-arab'
    const nextLocale = 'fa-IR-u-nu-arabext'
    const numbers = await page.evaluate(([locale, nextLocale]) => [locale, nextLocale].map(value =>
      [12, 9].map(number => new Intl.NumberFormat(value, { useGrouping: false }).format(number))), [locale, nextLocale])
    const [[oldDigits], [newDigits, unavailableDigit]] = numbers
    const type = async (wheel, digits) => {
      for (const digit of digits) await pressLocalizedDigit(page, wheel, digit, cdp)
      await page.keyboard.press('Enter')
      await page.clock.runFor(64)
    }
    for (const loop of [false, true]) {
      const wheel = await mountLocalizedMonth(page, { locale, custom: true, loop })
      const labels = await wheel.locator('[role="option"]').allTextContents()
      await type(wheel, oldDigits)
      assert.equal((await typingWheelState(wheel)).value, '2026-12-25T00:00:00.000Z')
      await page.evaluate(nextLocale => {
        typingPicker.setValue(new Date(2026, 5, 25))
        typingPicker.update({ locale: nextLocale })
        typingChanges.length = 0
        typingKeys.length = 0
      }, nextLocale)
      assert.deepEqual(await wheel.locator('[role="option"]').allTextContents(), labels)
      if (oldDigits !== newDigits && oldDigits !== '12') {
        await type(wheel, oldDigits)
        assert.equal((await typingWheelState(wheel)).value, '2026-06-25T00:00:00.000Z')
        assert.deepEqual((await typingWheelState(wheel)).changes, [])
      }
      await type(wheel, newDigits)
      assert.equal((await typingWheelState(wheel)).value, '2026-12-25T00:00:00.000Z')
      assert.deepEqual((await typingWheelState(wheel)).changes, [['2026-12-25T00:00:00.000Z', 'select']])

      const bounded = await mountLocalizedMonth(page, { locale: nextLocale, loop, bounded: true })
      await pressLocalizedDigit(page, bounded, unavailableDigit, cdp)
      await page.clock.runFor(800)
      const rejected = await typingWheelState(bounded)
      assert.equal(rejected.value, '2026-06-25T00:00:00.000Z')
      assert.deepEqual([rejected.centered, rejected.selected, rejected.active, rejected.buffer, rejected.changes],
        ['6', '6', '6', null, []])
      assert.deepEqual(rejected.keys, [[unavailableDigit, false, Boolean(cdp)]])

      const ascii = await mountLocalizedMonth(page, { locale: nextLocale, loop })
      await page.keyboard.press('1')
      await page.keyboard.press('2')
      await page.keyboard.press('Enter')
      assert.equal((await typingWheelState(ascii)).value, '2026-12-25T00:00:00.000Z')

      const period = await mountLocalizedMonth(page, { locale: nextLocale, loop, period: true })
      await type(period, newDigits)
      const selected = await typingWheelState(period)
      assert.deepEqual([selected.value, selected.selected, selected.active, selected.changes],
        ['2026-12', '12', '12', [['2026-12', 'select']]])
    }
  } finally { await page.close() }
})

test('view-only updates discard keyboard previews without leaving a stale centered wheel', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await openTypingPage(page)
    for (const inline of [true, false]) for (const loop of [false, true]) for (const kind of ['day', 'minutes', 'month']) {
      const wheel = await mountTypingWheel(page, { kind, loop, inline })
      const before = await typingWheelState(wheel)
      const context = kind + ':' + loop + ':' + inline
      const digit = kind === 'minutes' ? '3' : '1'
      await page.keyboard.press(digit)
      await page.clock.runFor(64)
      const preview = await typingWheelState(wheel)
      assert.equal(preview.centered, digit, context)
      assert.equal(preview.active, digit, context)
      assert.equal(preview.buffer, digit, context)
      assert.equal(preview.value, before.value, context)
      assert.equal(preview.selected, before.selected, context)
      await page.evaluate(() => typingPicker.update({ pickerLabel: 'Updated label' }))
      await page.clock.runFor(800)
      const after = await typingWheelState(wheel)
      assert.deepEqual(after, { ...before, keys: [[digit, true, true]] }, context)
      assert.equal(await wheel.evaluate(element => element.ownerDocument.activeElement === element), true, context)
      await page.keyboard.press('Enter')
      await page.clock.runFor(64)
      assert.deepEqual(await typingWheelState(wheel), { ...after, keys: [[digit, true, true], ['Enter', true, true]] }, context)
      await page.keyboard.press('ArrowDown')
      await page.clock.runFor(64)
      const next = await typingWheelState(wheel)
      const expected = String(Number(before.selected) + 1)
      assert.deepEqual([next.centered, next.active, next.selected, next.buffer], [expected, expected, expected, null], context)
      const expectedValue = { day: '2026-06-26T00:00:00.000Z', month: '2026-04-25T00:00:00.000Z', minutes: '09:46' }[kind]
      assert.equal(next.value, expectedValue, context)
      assert.deepEqual(next.changes, [[expectedValue, 'select']], context)
    }
  } finally { await page.close() }
})

test('view updates retain pending non-preview scroll and recenter replaced typing labels', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openTypingPage(page)
    for (const loop of [false, true]) {
      const wheel = await mountTypingWheel(page, { loop })
      const pending = await wheel.evaluate(element => {
        const consumed = !element.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }))
        typingPicker.update({ pickerLabel: 'Updated label' })
        return { consumed, settling: element.classList.contains('is-settling'), value: typingPicker.value.getDate() }
      })
      assert.deepEqual(pending, { consumed: true, settling: true, value: 25 })
      await page.clock.runFor(200)
      const result = await typingWheelState(wheel)
      assert.deepEqual([result.centered, result.active, result.selected, result.value, result.changes],
        ['26', '26', '26', '2026-06-26T00:00:00.000Z', [['2026-06-26T00:00:00.000Z', 'select']]])

      const month = await mountTypingWheel(page, { kind: 'month', loop })
      await page.keyboard.press('1')
      const preview = await typingWheelState(month)
      assert.equal(preview.buffer, '1')
      await page.evaluate(() => typingPicker.update({ monthDisplay: 'numeric' }))
      await page.clock.runFor(800)
      const updated = await typingWheelState(month)
      assert.deepEqual([updated.centered, updated.active, updated.selected, updated.buffer, updated.changes],
        ['3', '3', '3', null, []])
      assert.equal(await month.locator('[aria-selected="true"]').textContent(), '3')
    }
  } finally { await page.close() }
})
