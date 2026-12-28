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
