import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

for (const family of ['wheel', 'calendar', 'editable']) {
  test(family + ' distinguishes internal and external pointers in nested closed shadow roots', async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await page.goto(url)
      const result = await page.evaluate(async family => {
        const { DatePicker, CalendarDatePicker, createDatePickerInput } = await import('./dist/index.js')
        const outer = document.createElement('div')
        document.body.append(outer)
        const outerRoot = outer.attachShadow({ mode: 'closed' })
        const inner = document.createElement('div')
        outerRoot.append(inner)
        const shadow = inner.attachShadow({ mode: 'closed' })
        const host = document.createElement('div')
        const sibling = document.createElement('button')
        shadow.append(host, sibling)
        const options = { value: new Date(2026, 6, 14), now: () => new Date(2026, 6, 14) }
        const picker = family === 'wheel' ? new DatePicker(host, options)
          : family === 'calendar' ? new CalendarDatePicker(host, options)
          : createDatePickerInput(host, { view: 'calendar', ...options })
        const open = () => family === 'editable' ? picker.input.getAttribute('aria-expanded') === 'true' : picker.isOpen
        const pointer = target => {
          target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerId: 7 }))
          target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, pointerId: 7 }))
        }
        try {
          picker.open()
          const wasOpen = open()
          pointer(picker.element.querySelector('button') ?? picker.element)
          await Promise.resolve()
          const internal = open()
          pointer(sibling)
          await Promise.resolve()
          const siblingClosed = !open()
          picker.open()
          pointer(outer)
          await Promise.resolve()
          const hostClosed = !open()
          picker.open()
          pointer(document.body)
          await Promise.resolve()
          const documentClosed = !open()
          return { wasOpen, internal, siblingClosed, hostClosed, documentClosed }
        } finally { picker.destroy(); outer.remove() }
      }, family)
      assert.deepEqual(result, { wasOpen: true, internal: true, siblingClosed: true, hostClosed: true, documentClosed: true })
    } finally { await page.close() }
  })
}
