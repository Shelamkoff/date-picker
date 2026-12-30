import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('open editable popup follows a resized anchor without a window resize', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    const fixture = new URL('./editable-anchor-resize.html', url).href
    await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount"></div>' }))
    await page.goto(fixture)
    for (const tree of ['light', 'closed']) for (const view of ['wheel', 'calendar', 'time', 'period']) await t.test(view + ':' + tree, async () => {
      const result = await page.evaluate(async ({ tree, view }) => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const outer = document.createElement('div')
        outer.style.cssText = 'position:fixed;top:20px;left:40px'
        document.querySelector('#mount').append(outer)
        const root = tree === 'closed' ? outer.attachShadow({ mode: 'closed' }) : outer
        if (tree === 'closed') {
          const style = document.createElement('style'); style.textContent = await (await fetch('./src/style.css')).text()
          root.append(style)
        }
        const host = document.createElement('div')
        host.style.width = '380px'; root.append(host)
        const value = view === 'time' ? '09:30' : view === 'period' ? '2026-07' : new Date(2026, 6, 14)
        const picker = createDatePickerInput(host, { view, value })
        const popup = picker.element.querySelector('[role=dialog]')
        let windowResizes = 0
        const onResize = () => { windowResizes++ }
        window.addEventListener('resize', onResize)
        const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const read = () => {
          const anchor = picker.input.getBoundingClientRect(), panel = popup.getBoundingClientRect()
          return { width: Math.round(anchor.width), popupWidth: Math.round(panel.width), gap: Math.round(panel.top - anchor.bottom) }
        }
        try {
          picker.open(); await settle()
          const initial = read()
          host.style.width = '620px'
          picker.input.style.height = '70px'
          await settle()
          const grown = read()
          host.style.width = '430px'
          picker.input.style.height = '52px'
          await settle()
          const shrunk = read()
          return { initial, grown, shrunk, windowResizes, open: picker.input.getAttribute('aria-expanded') }
        } finally { window.removeEventListener('resize', onResize); picker.destroy(); outer.remove() }
      }, { tree, view })
      assert.equal(result.windowResizes, 0)
      assert.equal(result.open, 'true')
      assert.ok(result.grown.width > result.initial.width && result.shrunk.width < result.grown.width)
      for (const state of [result.initial, result.grown, result.shrunk]) {
        assert.equal(state.popupWidth, state.width, JSON.stringify(result))
        assert.equal(state.gap, 7, JSON.stringify(result))
      }
    })
  } finally { await browser.close() }
})

test('anchor observation lives only with the open panel, follows a tree move and uses the owner document realm', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput, DatePicker } = await import('./dist/index.js')
      const frame = document.createElement('iframe')
      frame.style.cssText = 'width:900px;height:850px'
      const ready = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
      frame.srcdoc = '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width:380px"></div>'
      document.body.append(frame)
      await ready
      const doc = frame.contentDocument, owner = frame.contentWindow
      function track(realm) {
        const Original = realm.ResizeObserver
        const counts = { active: 0, started: 0, stopped: 0, deliveries: 0, boxes: [] }
        realm.ResizeObserver = class extends Original {
          anchors = new Set()
          constructor(callback) {
            super((entries, observer) => {
              if (entries.some(entry => entry.target.matches('.sdp-date-input__field'))) counts.deliveries++
              callback(entries, observer)
            })
          }
          observe(target, options) {
            super.observe(target, options)
            if (target.matches('.sdp-date-input__field') && !this.anchors.has(target)) {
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
      const settle = () => new Promise(resolve => owner.requestAnimationFrame(() => owner.requestAnimationFrame(() => owner.requestAnimationFrame(resolve))))
      const field = createDatePickerInput(host, { view: 'time', value: '09:30' })
      const panel = field.element.querySelector('[role=dialog]')
      const counts = ownerTrack.counts
      let inline, direct
      try {
        const initial = counts.active
        field.open(); field.open(); await settle()
        const opened = counts.active, starts = counts.started
        const deliveries = counts.deliveries
        const originalWidth = panel.style.width
        field.close()
        const closed = counts.active
        host.style.width = '510px'; await settle()
        const closedDeliveries = counts.deliveries - deliveries
        const closedUnchanged = panel.style.width === originalWidth
        const shadowHost = doc.createElement('div')
        doc.body.append(shadowHost)
        const shadow = shadowHost.attachShadow({ mode: 'closed' })
        const style = doc.createElement('style'); style.textContent = await (await fetch('./src/style.css')).text()
        shadow.append(style, host)
        field.refreshFormOwner()
        field.open(); await settle()
        const reopened = counts.active
        const checkWidth = () => Math.round(panel.getBoundingClientRect().width) === Math.round(field.input.getBoundingClientRect().width)
        const reopenedWidth = checkWidth()
        host.style.width = '450px'; await settle()
        const movedWidth = checkWidth()
        field.destroy()
        const destroyed = counts.active, ownedRemoved = host.childElementCount === 0
        inline = createDatePickerInput(host, { view: 'time', value: '09:30', options: { inline: true } })
        inline.open()
        direct = new DatePicker(host, { value: new Date(2026, 6, 14) })
        direct.open(); await settle()
        const otherWidgets = counts.active
        return { initial, opened, starts, closed, closedDeliveries, closedUnchanged, reopened, reopenedWidth, movedWidth,
          destroyed, ownedRemoved, otherWidgets, started: counts.started, stopped: counts.stopped, boxes: counts.boxes,
          topStarted: topTrack.counts.started }
      } finally {
        inline?.destroy(); direct?.destroy(); field.destroy()
        ownerTrack.restore(); topTrack.restore(); frame.remove()
      }
    })
    assert.deepEqual(result, {
      initial: 0, opened: 1, starts: 1, closed: 0, closedDeliveries: 0, closedUnchanged: true,
      reopened: 1, reopenedWidth: true, movedWidth: true, destroyed: 0, ownedRemoved: true, otherWidgets: 0,
      started: 2, stopped: 2, boxes: ['border-box', 'border-box'], topStarted: 0,
    })
  } finally { await browser.close() }
})
