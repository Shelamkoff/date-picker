import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function openPage(page, location = 'bottom:20px') {
  const fixture = new URL('./editable-panel-content-resize.html', url).href
  await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body:
    `<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="host" style="position:fixed;${location};left:100px;width:300px"></div>` }))
  await page.goto(fixture)
  await page.evaluate(() => {
    window.resizeLoopErrors = []
    window.addEventListener('error', event => { if (/ResizeObserver/.test(event.message)) resizeLoopErrors.push(event.message) })
  })
}

async function mount(page, view = 'calendar') {
  await page.evaluate(async view => {
    const { createDatePickerInput } = await import('./dist/index.js')
    const host = document.querySelector('#host')
    window.fixture?.field.destroy(); window.fixture?.release()
    let windowResizes = 0
    const onResize = () => { windowResizes++ }
    window.addEventListener('resize', onResize)
    const value = view === 'period' ? '2026-02' : view === 'time' ? '09:30' : new Date(2026, 1, 14)
    const field = createDatePickerInput(host, { view, value, options: view === 'calendar'
      ? { locale: 'en-US', fixedWeeks: false, weekStartsOn: 0, monthYearNavigation: true, showWeekNumbers: true }
      : {} })
    window.fixture = { field, resizes: () => windowResizes, release: () => window.removeEventListener('resize', onResize) }
    field.open()
  }, view)
  await settle(page)
}

const settle = (page, frames = 4) => page.evaluate(frames => new Promise(resolve => {
  const next = () => { if (--frames <= 0) resolve(); else requestAnimationFrame(next) }
  requestAnimationFrame(next)
}), frames)

function state(page) {
  return page.evaluate(() => {
    const { field, resizes } = fixture
    const panel = field.element.querySelector('.sdp-date-input__panel')
    const a = field.input.getBoundingClientRect(), p = panel.getBoundingClientRect()
    return { anchor: { top: a.top, bottom: a.bottom, left: a.left, right: a.right, width: a.width },
      panel: { top: p.top, bottom: p.bottom, left: p.left, right: p.right, width: p.width, height: p.height, scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight },
      gapAbove: a.top - p.bottom, gapBelow: p.top - a.bottom, above: p.top < a.top,
      maxHeight: Number.parseFloat(panel.style.maxHeight), rows: panel.querySelectorAll('.sdp-calendar__week').length,
      period: Boolean(panel.querySelector('.sdp-period')), viewport: { width: innerWidth, height: innerHeight },
      resizes: resizes(), expanded: field.input.getAttribute('aria-expanded'),
    }
  })
}

function assertPlaced(result, above, label) {
  assert.equal(result.above, above, label)
  assert.ok(Math.abs((above ? result.gapAbove : result.gapBelow) - 7) <= 1, `${label}: ${JSON.stringify(result)}`)
  assert.ok(result.panel.top >= 7 && result.panel.bottom <= result.viewport.height - 7, label)
  assert.ok(result.panel.left >= 7 && result.panel.right <= result.viewport.width - 7, label)
  assert.ok(result.panel.height <= result.maxHeight + 1, label)
  assert.equal(result.expanded, 'true', label)
}

test('an above-anchored editable calendar stays clear of its input when the next month adds a visible week', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 640 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page); await mount(page)
    const february = await state(page)
    assert.equal(february.rows, 4)
    assertPlaced(february, true, 'February')
    await page.locator('.sdp-calendar__nav--next').click(); await settle(page)
    const march = await state(page)
    assert.equal(march.rows, 5)
    assert.deepEqual(march.anchor, february.anchor)
    assert.equal(march.resizes, 0)
    assert.ok(march.panel.height > february.panel.height)
    assertPlaced(march, true, 'March')
    assert.deepEqual(await page.evaluate(() => resizeLoopErrors), [])
  } finally { await page.close() }
})

for (const [above, location] of [[true, 'bottom:20px'], [false, 'top:20px']]) {
  test(`editable calendar stays anchored ${above ? 'above' : 'below'} through variable weeks and period navigation`, async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 640 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    try {
      await openPage(page, location); await mount(page)
      const original = await state(page)
      const assertUnmoved = result => {
        assert.deepEqual(result.anchor, original.anchor)
        assert.deepEqual(result.viewport, original.viewport)
        assert.equal(result.resizes, original.resizes)
        assert.equal(result.panel.width, original.panel.width)
        assertPlaced(result, above, JSON.stringify(result))
      }
      assertUnmoved(original)
      for (const weeks of [5, 5, 6]) {
        await page.locator('.sdp-calendar__nav--next').click(); await settle(page)
        const result = await state(page)
        assert.equal(result.rows, weeks)
        assertUnmoved(result)
      }
      const expanded = await state(page)
      await page.locator('.sdp-calendar__caption').click(); await settle(page)
      const period = await state(page)
      assert.equal(period.period, true)
      assert.ok(period.panel.height < expanded.panel.height)
      assertUnmoved(period)
      await page.locator('.sdp-calendar__back').click(); await settle(page)
      const returned = await state(page)
      assert.equal(returned.period, false)
      assert.equal(returned.rows, 6)
      assert.equal(returned.panel.height, expanded.panel.height)
      assertUnmoved(returned)
      for (const weeks of [5, 5, 4]) {
        await page.locator('.sdp-calendar__nav--previous').click(); await settle(page)
        const result = await state(page)
        assert.equal(result.rows, weeks)
        assertUnmoved(result)
      }
      assert.deepEqual(await page.evaluate(() => resizeLoopErrors), [])
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}

test('changing natural panel height can flip sides and retain the correct scrollable viewport cap', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await openPage(page, 'top:20px'); await mount(page)
    const natural = await state(page)
    const belowSpace = Math.ceil(natural.panel.height) + 16
    const aboveSpace = belowSpace + 40
    const viewportHeight = aboveSpace + belowSpace + natural.anchor.bottom - natural.anchor.top + 30
    await page.setViewportSize({ width: 800, height: Math.ceil(viewportHeight) })
    // Set up a real anchor with space on both sides: four weeks fit below,
    // five exceed that space, and six need the available height cap above.
    await page.evaluate(aboveSpace => {
      const { field } = fixture, host = document.querySelector('#host')
      field.close()
      const offset = field.input.getBoundingClientRect().top - host.getBoundingClientRect().top
      host.style.top = `${aboveSpace + 15 - offset}px`
      field.open()
    }, aboveSpace)
    await settle(page)
    const original = await state(page)
    assertPlaced(original, false, 'four weeks initially fit below')
    assert.equal(original.rows, 4)
    const check = (result, above, label) => {
      assertPlaced(result, above, label)
      assert.deepEqual(result.anchor, original.anchor, label)
      assert.deepEqual(result.viewport, original.viewport, label)
      assert.equal(result.resizes, original.resizes, label)
      const available = above ? result.anchor.top - 15 : result.viewport.height - result.anchor.bottom - 15
      assert.equal(result.maxHeight, Math.max(1, Math.floor(available)), label)
    }
    await page.locator('.sdp-calendar__nav--next').click(); await settle(page)
    let grown = await state(page)
    assert.equal(grown.rows, 5)
    check(grown, true, 'five weeks flip above')
    await page.locator('.sdp-calendar__nav--next').click(); await settle(page)
    await page.locator('.sdp-calendar__nav--next').click(); await settle(page)
    grown = await state(page)
    assert.equal(grown.rows, 6)
    check(grown, true, 'six weeks respect max height')
    assert.ok(grown.panel.scrollHeight > grown.panel.clientHeight, JSON.stringify(grown))
    await page.locator('.sdp-calendar__caption').click(); await settle(page)
    const chooser = await state(page)
    assert.equal(chooser.period, true)
    assert.ok(chooser.panel.height < grown.panel.height)
    check(chooser, false, 'shorter chooser fits below')
    await page.locator('.sdp-calendar__back').click(); await settle(page)
    const returned = await state(page)
    assert.equal(returned.period, false)
    check(returned, true, 'return to six weeks')
    assert.ok(returned.panel.scrollHeight > returned.panel.clientHeight)
    for (const weeks of [5, 5, 4]) {
      await page.locator('.sdp-calendar__nav--previous').click(); await settle(page)
      const result = await state(page)
      assert.equal(result.rows, weeks)
      check(result, weeks > 4, 'navigate back')
    }
    assert.deepEqual(await page.evaluate(() => resizeLoopErrors), [])
    assert.deepEqual(errors, [])
  } finally { await page.close() }
})

test('all editable widget families follow their own measured content height without moving the anchor', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await openPage(page)
    for (const view of ['wheel', 'calendar', 'time', 'period']) {
      await mount(page, view)
      const original = await state(page)
      assertPlaced(original, true, view)
      const widget = page.locator('.sdp-date-input__panel > .sdp-datepicker')
      await widget.evaluate(element => { element.style.paddingBottom = '64px' })
      await settle(page)
      const larger = await state(page)
      assert.ok(larger.panel.height > original.panel.height + 30, view)
      assert.deepEqual(larger.anchor, original.anchor, view)
      assert.equal(larger.resizes, original.resizes, view)
      assertPlaced(larger, true, view)
      await widget.evaluate(element => element.style.removeProperty('padding-bottom'))
      await settle(page)
      const restored = await state(page)
      assert.ok(Math.abs(restored.panel.height - original.panel.height) <= 1, view)
      assert.deepEqual(restored.anchor, original.anchor, view)
      assertPlaced(restored, true, view)
    }
    assert.deepEqual(await page.evaluate(() => resizeLoopErrors), [])
    assert.deepEqual(errors, [])
  } finally { await page.close() }
})

test('the owner-realm panel size observation is open-only, stable and cannot act after retirement', async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  try {
    await openPage(page, 'top:20px')
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const frame = document.createElement('iframe')
      frame.style.cssText = 'width:900px;height:850px'
      const ready = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
      frame.srcdoc = '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="position:fixed;bottom:20px;left:100px;width:300px"></div>'
      document.body.append(frame); await ready
      const doc = frame.contentDocument, owner = frame.contentWindow
      function track(realm) {
        const Native = realm.ResizeObserver, records = [], loopErrors = []
        const onError = event => { if (/ResizeObserver/.test(event.message)) loopErrors.push(event.message) }
        realm.addEventListener('error', onError)
        realm.ResizeObserver = class extends Native {
          constructor(callback) {
            const record = { active: false, registered: false, targets: [], deliveries: 0, disconnects: 0 }
            super((entries, observer) => {
              if (record.registered) record.deliveries++
              callback(entries, observer)
            })
            record.fire = () => callback([], this)
            this.record = record
          }
          observe(target, options) {
            super.observe(target, options)
            if (target.matches('.sdp-date-input__field') && !this.record.registered) {
              this.record.registered = true; this.record.active = true; records.push(this.record)
            }
            if (this.record.registered) this.record.targets.push({ target, box: options?.box })
          }
          disconnect() {
            super.disconnect()
            if (this.record.registered && this.record.active) { this.record.active = false; this.record.disconnects++ }
          }
        }
        return { records, loopErrors, restore() { realm.ResizeObserver = Native; realm.removeEventListener('error', onError) } }
      }
      const topTrack = track(window), ownerTrack = track(owner), host = doc.querySelector('#mount')
      const nativeRequest = owner.requestAnimationFrame, nativeCancel = owner.cancelAnimationFrame
      const capturedFrames = []
      let captureFrame = false
      owner.requestAnimationFrame = function (callback) {
        const record = { callback, delivered: false, canceled: false }
        record.id = nativeRequest.call(owner, time => { record.delivered = true; callback(time) })
        if (captureFrame) capturedFrames.push(record)
        return record.id
      }
      owner.cancelAnimationFrame = function (id) {
        const record = capturedFrames.find(frame => frame.id === id)
        if (record) record.canceled = true
        nativeCancel.call(owner, id)
      }
      const settle = (frames = 6) => new Promise(resolve => {
        const next = () => { if (--frames <= 0) resolve(); else owner.requestAnimationFrame(next) }
        owner.requestAnimationFrame(next)
      })
      const field = createDatePickerInput(host, { view: 'calendar', value: new Date(2026, 1, 14), options: { fixedWeeks: false, locale: 'en-US' } })
      const panel = field.element.querySelector('.sdp-date-input__panel'), widget = panel.firstElementChild
      const snapshot = () => ({ records: ownerTrack.records.length, active: ownerTrack.records.filter(record => record.active).length })
      const gap = () => field.input.getBoundingClientRect().top - panel.getBoundingClientRect().bottom
      let inline
      try {
        const initial = snapshot()
        field.open(); field.open(); await settle()
        const opened = snapshot(), first = ownerTrack.records[0]
        const firstTargets = first.targets.map(entry => ({ anchor: entry.target === field.input, widget: entry.target === widget, box: entry.box }))
        const beforeGrowth = first.deliveries, gapBefore = gap()
        widget.style.paddingBottom = '64px'; await settle()
        const afterGrowth = first.deliveries, gapAfter = gap()
        await settle(10)
        const stable = first.deliveries === afterGrowth
        captureFrame = true; first.fire(); captureFrame = false
        const firstFrame = capturedFrames[0]
        field.close()
        const canceledPendingFrame = Boolean(firstFrame?.canceled && !firstFrame.delivered)
        const closed = snapshot(), closedPosition = [panel.style.top, panel.style.width], closedAt = first.deliveries
        host.style.width = '380px'; widget.style.paddingBottom = '28px'; await settle(8)
        const closedUnchanged = closedPosition.join('/') === [panel.style.top, panel.style.width].join('/') && first.deliveries === closedAt
        field.open(); await settle()
        const reopened = snapshot(), second = ownerTrack.records[1]
        const beforeStale = panel.style.width
        host.style.width = '440px'
        captureFrame = true; second.fire(); first.fire(); captureFrame = false
        // Deliberately deliver the captured retired callback after the new
        // lifetime's frame is already queued. It must not move or cancel it.
        firstFrame?.callback(owner.performance.now())
        const staleUnchanged = panel.style.width === beforeStale
        const onlyOneNewFrame = capturedFrames.length === 2
        await settle()
        const newFrameDelivered = capturedFrames[1]?.delivered === true
        const newWidth = Math.round(panel.getBoundingClientRect().width) === Math.round(field.input.getBoundingClientRect().width)
        const gapReopened = gap()
        field.destroy()
        const destroyed = snapshot(), hostEmpty = host.childElementCount === 0
        inline = createDatePickerInput(host, { view: 'calendar', value: new Date(2026, 1, 14), options: { inline: true } })
        inline.open(); await settle()
        const inlineUnobserved = snapshot()
        return { initial, opened, firstTargets, growthDelivered: afterGrowth > beforeGrowth, gapBefore, gapAfter, stable,
          closed, closedUnchanged, reopened, staleUnchanged, newWidth, gapReopened, destroyed, hostEmpty, inlineUnobserved,
          canceledPendingFrame, onlyOneNewFrame, newFrameDelivered,
          disconnects: [first.disconnects, second.disconnects], topRecords: topTrack.records.length,
          loopErrors: [...ownerTrack.loopErrors, ...topTrack.loopErrors] }
      } finally {
        inline?.destroy(); field.destroy(); ownerTrack.restore(); topTrack.restore()
        owner.requestAnimationFrame = nativeRequest; owner.cancelAnimationFrame = nativeCancel; frame.remove()
      }
    })
    assert.deepEqual(result.initial, { records: 0, active: 0 })
    assert.deepEqual(result.opened, { records: 1, active: 1 })
    assert.deepEqual(result.firstTargets, [{ anchor: true, widget: false, box: 'border-box' }, { anchor: false, widget: true, box: 'border-box' }])
    assert.ok(result.growthDelivered)
    for (const gap of [result.gapBefore, result.gapAfter, result.gapReopened]) assert.ok(Math.abs(gap - 7) <= 1, JSON.stringify(result))
    assert.equal(result.stable, true)
    assert.deepEqual(result.closed, { records: 1, active: 0 })
    assert.equal(result.closedUnchanged, true)
    assert.deepEqual(result.reopened, { records: 2, active: 1 })
    assert.equal(result.staleUnchanged, true)
    assert.equal(result.canceledPendingFrame, true)
    assert.equal(result.onlyOneNewFrame, true)
    assert.equal(result.newFrameDelivered, true)
    assert.equal(result.newWidth, true)
    assert.deepEqual(result.destroyed, { records: 2, active: 0 })
    assert.equal(result.hostEmpty, true)
    assert.deepEqual(result.inlineUnobserved, result.destroyed)
    assert.deepEqual(result.disconnects, [1, 1])
    assert.equal(result.topRecords, 0)
    assert.deepEqual(result.loopErrors, [])
    assert.deepEqual(errors, [])
  } finally { await page.close() }
})
