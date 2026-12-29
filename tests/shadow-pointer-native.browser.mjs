import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function fixture(page, root) {
  const location = new URL('native-shadow-pointer-harness.html', url).href
  await page.route(location, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="outer" style="box-sizing:border-box;width:460px;min-height:440px;padding:24px;background:#eee"></div><input id="outside" aria-label="Outside document" style="position:fixed;right:15px;top:15px">' }))
  await page.goto(location)
  await page.evaluate(async root => {
    const outer = document.querySelector('#outer')
    let tree = outer, inner = null, outerTree = outer
    if (root !== 'light') {
      outerTree = outer.attachShadow({ mode: root === 'open' ? 'open' : 'closed' })
      tree = outerTree
      if (root === 'nested') {
        inner = document.createElement('div')
        inner.style.cssText = 'box-sizing:border-box;width:390px;min-height:390px;padding:16px;background:#ddd'
        outerTree.append(inner)
        tree = inner.attachShadow({ mode: 'closed' })
      }
      const style = document.createElement('link')
      style.rel = 'stylesheet'; style.href = './src/style.css'
      const loaded = new Promise((resolve, reject) => { style.onload = resolve; style.onerror = reject })
      tree.append(style); await loaded
    }
    const host = tree.appendChild(document.createElement('div'))
    const sibling = tree.appendChild(document.createElement('input'))
    sibling.setAttribute('aria-label', 'Outside in same tree')
    sibling.style.cssText = 'position:fixed;right:220px;top:15px'
    const hit = target => {
      const rect = target.getBoundingClientRect()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      const scope = target.getRootNode()
      const found = scope.elementFromPoint(x, y)
      return { x, y, hit: target === found || target.contains(found) }
    }
    const padding = target => {
      const rect = target.getBoundingClientRect()
      const x = rect.left + 5, y = rect.top + 5
      const scope = target.getRootNode()
      return { x, y, hit: scope.elementFromPoint(x, y) === target }
    }
    window.shadowHarness = { root, outer, inner, tree, host, sibling, hit, padding, outside: document.querySelector('#outside') }
  }, root)
}

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
async function press(page, target, hold = false) {
  const point = await page.evaluate(target => {
    const harness = window.shadowHarness
    if (target === 'outer') return harness.padding(harness.outer)
    if (target === 'inner') return harness.padding(harness.inner)
    return harness.hit(harness[target])
  }, target)
  assert.equal(point.hit, true, 'actual native hit must target ' + target)
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  if (hold) await settle(page)
  else { await page.mouse.up(); await settle(page) }
}

for (const root of ['light', 'open', 'closed', 'nested']) {
  test(`native tree pointer and focus dispatch are classified exactly once (${root})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
    try {
      await fixture(page, root)
      await page.evaluate(async () => {
        const { listenTreeEvent } = await import('./dist/dom/tree-event.js')
        const h = window.shadowHarness
        h.target = h.host.appendChild(document.createElement('input'))
        h.outside.focus()
        h.events = []
        const callback = (event, inside) => h.events.push({ type: event.type, inside, trusted: event.isTrusted, phase: event.eventPhase })
        const releasePointer = listenTreeEvent(h.host, 'pointerdown', callback)
        const releaseFocus = listenTreeEvent(h.host, 'focusin', callback)
        h.release = () => { releasePointer(); releaseFocus() }
      })
      const drain = () => page.evaluate(() => window.shadowHarness.events.splice(0))
      try {
        for (const [target, inside] of [['target', true], ['sibling', false], ['outside', false]]) {
          await press(page, target)
          const events = await drain()
          assert.deepEqual(events.map(({ type, inside, trusted }) => ({ type, inside, trusted })), [
            { type: 'pointerdown', inside, trusted: true }, { type: 'focusin', inside, trusted: true },
          ], root + '/' + target + ': ' + JSON.stringify(events))
          if (inside) assert.ok(events.every(event => event.phase !== 0), 'definitive inside result is immediate')
        }
        // A hit directly on an enclosing shadow host never enters that tree.
        // This must still be a single outside dismissal, after dispatch.
        for (const target of root === 'nested' ? ['inner', 'outer'] : ['outer']) {
          await press(page, target)
          const events = await drain()
          const pointers = events.filter(event => event.type === 'pointerdown')
          assert.deepEqual(pointers.map(({ type, inside, trusted }) => ({ type, inside, trusted })), [
            { type: 'pointerdown', inside: false, trusted: true },
          ], root + '/' + target + ': ' + JSON.stringify(events))
          if (root !== 'light') assert.equal(pointers[0].phase, 0, 'ambiguous host-only hit waits for dispatch completion')
          assert.ok(events.filter(event => event.type === 'focusin').every(event => !event.inside && event.trusted))
        }
      } finally { await page.evaluate(() => window.shadowHarness.release()) }
    } finally { await page.close() }
  })

  test(`native wheel, calendar and editable selections survive internal pointers (${root})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      await fixture(page, root)
      const families = ['wheel', 'calendar', 'editable-calendar', 'editable-wheel', 'editable-time', 'editable-period']
      const failures = []
      for (const family of families) {
        await page.evaluate(async family => {
          const { DatePicker, CalendarDatePicker, createDatePickerInput, civilDayNumber } = await import('./dist/index.js')
          const h = window.shadowHarness
          const date = day => new Date(2026, 6, day, 14, 35)
          const changes = []
          const valueOf = value => value instanceof Date ? value.getDate() : value
          const notify = (value, reason) => changes.push([valueOf(value), reason])
          const common = { value: date(12), now: () => date(14), showNow: true, onChange: notify }
          const configured = family === 'wheel' ? new DatePicker(h.host, common)
            : family === 'calendar' ? new CalendarDatePicker(h.host, common)
              : family === 'editable-calendar' ? createDatePickerInput(h.host, { view: 'calendar', value: date(12),
                options: { now: () => date(14) }, onChange: notify })
                : family === 'editable-wheel' ? createDatePickerInput(h.host, { value: date(12),
                  options: { now: () => date(14), showNow: true }, onChange: notify })
                  : family === 'editable-time' ? createDatePickerInput(h.host, { view: 'time', value: '12:00',
                    options: { now: () => date(14), showNow: true }, onChange: notify })
                    : createDatePickerInput(h.host, { view: 'period', value: '2026-07', onChange: notify })
          h.picker = configured
          h.changes = changes
          h.read = () => ({
            open: family.startsWith('editable') ? configured.input.getAttribute('aria-expanded') === 'true' : configured.isOpen,
            value: valueOf(configured.value), changes: [...changes],
          })
          configured.open()
          h.target = configured.element.querySelector(family.includes('calendar')
            ? `[data-day-ordinal="${civilDayNumber(2026, 7, 14)}"]`
            : family === 'editable-period' ? 'button[value="2026-08"]' : '.sdp-datepicker__now')
          if (!h.target) throw new Error('Missing native selection target: ' + family)
          h.clicks = []
          h.target.addEventListener('click', event => h.clicks.push(event.isTrusted))
        }, family)
        try {
          await settle(page)
          const initial = await page.evaluate(() => window.shadowHarness.read())
          assert.equal(initial.open, true, root + '/' + family)
          await press(page, 'target', true)
          const held = await page.evaluate(() => window.shadowHarness.read())
          assert.deepEqual(held, initial, root + '/' + family + ': internal pointerdown does not dismiss or commit')
          await page.mouse.up()
          await settle(page)
          const state = await page.evaluate(() => ({ ...window.shadowHarness.read(), clicks: window.shadowHarness.clicks }))
          const value = family === 'editable-time' ? '14:35' : family === 'editable-period' ? '2026-08' : 14
          const reason = family.includes('calendar') || family === 'editable-period' ? 'select' : 'now'
          const closeAfter = family.includes('calendar') || family === 'editable-period'
          assert.deepEqual(state, { open: !closeAfter, value, changes: [[value, reason]], clicks: [true] }, root + '/' + family)
          if (closeAfter) {
            await page.evaluate(() => window.shadowHarness.picker.open())
            await settle(page)
          }
          await press(page, 'sibling')
          assert.equal(await page.evaluate(() => window.shadowHarness.read().open), false, root + '/' + family + ': real outside dismissal')
        } catch (error) { failures.push({ family, message: error.message }) }
        finally {
          await page.mouse.up()
          await page.evaluate(() => window.shadowHarness.picker.destroy())
        }
      }
      assert.deepEqual(errors, [])
      assert.deepEqual(failures, [], JSON.stringify(failures))
    } finally { await page.close() }
  })
}

test('releasing a tree listener cancels an ambiguous native host-only event without touching a new listener', async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
  try {
    await fixture(page, 'nested')
    await page.evaluate(async () => {
      const { listenTreeEvent } = await import('./dist/dom/tree-event.js')
      const h = window.shadowHarness
      h.target = h.host.appendChild(document.createElement('input'))
      h.old = []; h.next = []; h.retired = null
      const originalSet = window.setTimeout, originalClear = window.clearTimeout
      const timers = new Set()
      window.setTimeout = function (callback, delay, ...args) {
        const handle = originalSet.call(this, (...values) => { timers.delete(handle); callback(...values) }, delay, ...args)
        timers.add(handle); return handle
      }
      window.clearTimeout = function (handle) { timers.delete(handle); return originalClear.call(this, handle) }
      let release = listenTreeEvent(h.host, 'pointerdown', (event, inside) => h.old.push([inside, event.isTrusted]))
      h.outer.addEventListener('pointerdown', () => {
        const before = timers.size
        release()
        h.retired = { before, after: timers.size }
        release = listenTreeEvent(h.host, 'pointerdown', (event, inside) => h.next.push([inside, event.isTrusted]))
      }, { once: true })
      h.restore = () => { release(); window.setTimeout = originalSet; window.clearTimeout = originalClear }
    })
    try {
      await press(page, 'outer')
      const retired = await page.evaluate(() => ({ old: window.shadowHarness.old, next: window.shadowHarness.next, retired: window.shadowHarness.retired }))
      assert.deepEqual({ old: retired.old, next: retired.next, after: retired.retired.after }, { old: [], next: [], after: 0 })
      // Some engines finish dispatch before their microtask checkpoint.
      // Native dispatch needs no more than one task, and neither case can
      // retain a task or deliver the old event after release.
      assert.ok(retired.retired.before === 0 || retired.retired.before === 1)
      console.log('Native owner tasks before release:', retired.retired.before)
      await press(page, 'target')
      assert.deepEqual(await page.evaluate(() => window.shadowHarness.next), [[true, true]])
    } finally { await page.evaluate(() => window.shadowHarness.restore()) }
  } finally { await page.close() }
})

test('editable internal focus and a newer host reopen are not retired by an ambiguous native tree event', async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
  try {
    await fixture(page, 'nested')
    await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const h = window.shadowHarness
      h.changes = []; h.focuses = []
      const date = day => new Date(2026, 6, day, 12)
      const field = createDatePickerInput(h.host, { view: 'calendar', format: 'iso', value: date(12),
        options: { now: () => date(14) }, onChange: value => h.changes.push(value.getDate()) })
      h.picker = field
      field.element.addEventListener('focusin', event => h.focuses.push(event.isTrusted))
      field.focus(); field.open()
      h.read = () => ({ open: field.input.getAttribute('aria-expanded') === 'true',
        value: field.value.getDate(), text: field.input.value, changes: [...h.changes] })
    })
    try {
      await settle(page)
      await page.evaluate(() => {
        const h = window.shadowHarness
        h.picker.input.focus()
        h.focuses.length = 0
      })
      // Real sequential keyboard focus from the input into its own popup.
      await page.keyboard.press('Tab')
      await settle(page)
      assert.deepEqual(await page.evaluate(() => {
        const h = window.shadowHarness
        return { ...h.read(), focuses: h.focuses, focusInside: h.picker.element.contains(h.tree.activeElement)
          && h.tree.activeElement !== h.picker.input }
      }), { open: true, value: 12, text: '2026-07-12', changes: [], focuses: [true], focusInside: true })
      // A newer explicit open alone (no value edit) supersedes a pending
      // ambiguous outside event from the previous popup lifetime.
      await page.evaluate(() => {
        const h = window.shadowHarness
        h.outer.addEventListener('pointerdown', event => {
          event.preventDefault(); h.picker.close(); h.picker.open()
        }, { once: true })
      })
      await press(page, 'outer')
      assert.deepEqual(await page.evaluate(() => window.shadowHarness.read()),
        { open: true, value: 12, text: '2026-07-12', changes: [] })
      // Independently, a newer text edit in the same popup must not be
      // committed or dismissed by the retired deferred outside decision.
      await page.evaluate(() => {
        const h = window.shadowHarness
        h.outer.addEventListener('pointerdown', event => {
          event.preventDefault()
          h.picker.input.value = '2026-07-20'
          h.picker.input.dispatchEvent(new Event('input', { bubbles: true }))
        }, { once: true })
      })
      await press(page, 'outer')
      assert.deepEqual(await page.evaluate(() => window.shadowHarness.read()),
        { open: true, value: 12, text: '2026-07-20', changes: [] })
      // A new ordinary host-only hit still commits the valid draft and closes.
      await press(page, 'outer')
      assert.deepEqual(await page.evaluate(() => window.shadowHarness.read()),
        { open: false, value: 20, text: '2026-07-20', changes: [20] })
    } finally { await page.evaluate(() => window.shadowHarness.picker.destroy()) }
  } finally { await page.close() }
})
