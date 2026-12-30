import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('direct popup placement follows a resized anchor without a viewport resize', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    for (const family of ['wheel', 'calendar', 'time']) for (const side of ['right', 'left']) {
      await t.test(family + ':' + side, async () => {
        await page.evaluate(async ({ family, side }) => {
          const { DatePicker, CalendarDatePicker, TimePicker } = await import('./dist/index.js')
          document.body.replaceChildren()
          const host = document.createElement('div')
          host.id = 'anchor'
          host.style.cssText = 'position:fixed;top:50px;width:380px;z-index:100'
          host.style[side] = '20px'
          if (family === 'calendar' && side === 'left') host.dir = 'rtl'
          document.body.append(host)
          const changes = []
          const onChange = (value, reason) => changes.push([value instanceof Date ? value.getDate() : value, reason])
          const align = side === 'right' ? 'start' : 'end'
          const picker = family === 'wheel' ? new DatePicker(host, { value: new Date(2026, 6, 14), popoverAlign: align, locale: 'en-US', onChange })
            : family === 'calendar' ? new CalendarDatePicker(host, { value: new Date(2026, 6, 14), closeOnSelect: false, locale: 'en-US', onChange })
              : new TimePicker(host, { value: '09:30', popoverAlign: align, locale: 'en-US', onChange })
          const panel = picker.element.querySelector('.sdp-datepicker__popover')
          let resizes = 0
          const onResize = () => { resizes++ }
          window.addEventListener('resize', onResize)
          const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
          const read = () => {
            const rect = panel.getBoundingClientRect(), anchor = picker.element.getBoundingClientRect()
            return { left: rect.left, right: rect.right, width: rect.width, anchorLeft: anchor.left, anchorRight: anchor.right,
              anchorWidth: anchor.width, transform: panel.style.transform, resizes, isOpen: picker.isOpen, viewport: innerWidth }
          }
          window.fixture = { picker, host, changes, settle, read, cleanup: () => { window.removeEventListener('resize', onResize); picker.destroy(); host.remove() } }
          picker.open()
          await settle()
        }, { family, side })
        try {
          const initial = await page.evaluate(() => fixture.read())
          const narrowed = await page.evaluate(async () => { fixture.host.style.width = '120px'; await fixture.settle(); return fixture.read() })
          assert.equal(narrowed.resizes, 0)
          assert.equal(narrowed.viewport, initial.viewport)
          assert.ok(narrowed.anchorWidth < initial.anchorWidth)
          for (const state of [initial, narrowed]) {
            assert.equal(state.isOpen, true)
            assert.ok(state.anchorLeft >= 0 && state.anchorRight <= state.viewport, 'anchor remains fully inside viewport')
            assert.ok(state.left >= 7.5 && state.right <= state.viewport - 7.5, 'popup fits viewport: ' + JSON.stringify(state))
          }
          assert.notEqual(narrowed.transform, initial.transform, 'narrow anchor recomputes collision correction')
          if (family === 'calendar') {
            await page.locator('#anchor .sdp-calendar__day:not(.is-outside)').filter({ hasText: /^15$/ }).click()
          } else {
            const wheel = page.getByRole('listbox', { name: family === 'time' ? 'Minute' : 'Day' })
            await wheel.focus()
            await page.keyboard.press('ArrowDown')
          }
          const chosen = await page.evaluate(() => ({ value: fixture.picker.value instanceof Date ? fixture.picker.value.getDate() : fixture.picker.value, changes: fixture.changes }))
          const expected = family === 'time' ? '09:31' : 15
          assert.deepEqual(chosen, { value: expected, changes: [[expected, 'select']] })
          const restored = await page.evaluate(async () => { fixture.host.style.width = '380px'; await fixture.settle(); return fixture.read() })
          assert.equal(restored.resizes, 0)
          assert.equal(restored.isOpen, true)
          assert.ok(Math.abs(restored.left - initial.left) < 1 && Math.abs(restored.right - initial.right) < 1, 'grow restores preferred alignment')
          assert.equal(restored.transform, initial.transform)
        } finally { await page.evaluate(() => fixture.cleanup()) }
      })
    }
  } finally { await browser.close() }
})

test('direct anchor observer is owner-realm, open-only, and retired on close or destruction', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 950 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { DatePicker, CalendarDatePicker, TimePicker } = await import('./dist/index.js')
      const frame = document.createElement('iframe')
      frame.style.cssText = 'width:900px;height:850px'
      const ready = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
      frame.srcdoc = '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width:380px"></div>'
      document.body.replaceChildren(frame)
      await ready
      const doc = frame.contentDocument, owner = frame.contentWindow
      function track(realm) {
        const Original = realm.ResizeObserver
        const counts = { active: 0, started: 0, stopped: 0, deliveries: 0, boxes: [] }
        realm.ResizeObserver = class extends Original {
          anchors = new Set()
          constructor(callback) {
            super((entries, observer) => {
              if (entries.some(entry => entry.target.matches('.sdp-datepicker'))) counts.deliveries++
              callback(entries, observer)
            })
          }
          observe(target, options) {
            super.observe(target, options)
            if (target.matches('.sdp-datepicker') && !this.anchors.has(target)) {
              this.anchors.add(target)
              counts.started++; counts.active++; counts.boxes.push(options?.box)
            }
          }
          disconnect() {
            super.disconnect()
            counts.active -= this.anchors.size; counts.stopped += this.anchors.size
            this.anchors.clear()
          }
        }
        return { counts, restore: () => { realm.ResizeObserver = Original } }
      }
      const topTrack = track(window), ownerTrack = track(owner)
      const host = doc.querySelector('#mount')
      const settle = () => new Promise(resolve => owner.requestAnimationFrame(() => owner.requestAnimationFrame(() => owner.requestAnimationFrame(() => owner.requestAnimationFrame(resolve)))))
      const counts = ownerTrack.counts
      const rows = []
      const create = (family, inline) => family === 'wheel' ? new DatePicker(host, { value: new Date(2026, 6, 14), inline })
        : family === 'calendar' ? new CalendarDatePicker(host, { value: new Date(2026, 6, 14), inline })
          : new TimePicker(host, { value: '09:30', inline })
      try {
        for (const family of ['wheel', 'calendar', 'time']) {
          const picker = create(family, false)
          try {
            const initial = counts.active
            picker.open(); picker.open(); await settle()
            const opened = counts.active
            const started = counts.started
            const beforeClose = counts.deliveries
            picker.close()
            const closed = counts.active
            host.style.width = '510px'; await settle()
            const closedDeliveries = counts.deliveries - beforeClose
            picker.open(); await settle()
            const reopened = counts.active
            picker.destroy()
            const destroyed = counts.active
            const inline = create(family, true)
            inline.open(); await settle()
            const inlineActive = counts.active
            inline.destroy()
            host.style.width = '380px'
            rows.push({ family, initial, opened, started, closed, closedDeliveries, reopened, destroyed, inlineActive })
          } finally { picker.destroy() }
        }
        return { rows, counts: { ...counts }, topStarted: topTrack.counts.started }
      } finally { ownerTrack.restore(); topTrack.restore(); frame.remove() }
    })
    for (const [index, row] of result.rows.entries()) assert.deepEqual(row,
      { family: row.family, initial: 0, opened: 1, started: index * 2 + 1, closed: 0, closedDeliveries: 0, reopened: 1, destroyed: 0, inlineActive: 0 })
    assert.equal(result.counts.active, 0)
    assert.equal(result.counts.started, 6)
    assert.equal(result.counts.stopped, 6)
    assert.deepEqual(result.counts.boxes, Array(6).fill('border-box'))
    assert.equal(result.topStarted, 0)
  } finally { await browser.close() }
})
