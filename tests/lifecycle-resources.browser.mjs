import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'
import { markerNames, retentionAudit } from './heap-retention.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function fixture(page) {
  const location = new URL('lifecycle-harness.html', url).href
  await page.route(location, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="en"><link rel="stylesheet" href="./src/style.css"><body></body></html>',
  }))
  await page.goto(location)
  await page.evaluate(async () => {
    const { DatePicker, CalendarDatePicker, TimePicker, createPeriodPicker, createDatePickerInput } = await import('./dist/index.js')
    class PickerLifetimeInstanceMarker {}
    class PickerLifetimeElementMarker {}
    class PickerLifetimeCallbackMarker { calls = 0 }
    const seed = () => new Date(2026, 6, 14, 12, 30)
    window.exercisePicker = (family, shadowMode, changes) => {
      const outer = document.createElement('div')
      document.body.append(outer)
      const tree = shadowMode ? outer.attachShadow({ mode: shadowMode }) : outer
      if (shadowMode) {
        const link = document.createElement('link')
        link.rel = 'stylesheet'; link.href = './src/style.css'; tree.append(link)
      }
      const form = document.createElement('form')
      tree.append(form)
      const host = document.createElement('div')
      const keep = document.createElement('span')
      keep.textContent = 'consumer-owned'
      host.append(keep); form.append(host)
      const callbackMarker = new PickerLifetimeCallbackMarker()
      const onChange = () => { callbackMarker.calls++; changes.count++ }
      const date = { value: seed(), now: seed, onChange, pastYears: 2, futureYears: 2 }
      const picker = family === 'wheel' ? new DatePicker(host, { ...date, enableTime: true })
        : family === 'calendar' ? new CalendarDatePicker(host, { ...date, monthYearNavigation: true, months: 2 })
        : family === 'time' ? new TimePicker(host, { value: '12:30', onChange })
        : family === 'period-calendar' ? createPeriodPicker(host, { value: '2026-07', onChange })
        : family === 'period-wheel' ? createPeriodPicker(host, { view: 'wheel', value: '2026-07', onChange })
        : createDatePickerInput(host, { view: 'time', name: 'time', value: '12:30', onChange })
      const element = picker.element
      Object.defineProperty(picker, '__lifecycleProbe', { value: new PickerLifetimeInstanceMarker() })
      Object.defineProperty(element, '__lifecycleProbe', { value: new PickerLifetimeElementMarker() })
      picker.open?.()
      const calendar = element.querySelector('.sdp-calendar__caption')
      if (family === 'calendar') calendar?.click()
      for (const wheel of element.querySelectorAll('.sdp-wheel')) {
        wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 48, bubbles: true, cancelable: true }))
      }
      if (family === 'editable') {
        picker.input.value = '12:45'
        picker.input.dispatchEvent(new Event('input', { bubbles: true }))
        form.reset()
      }
      return {
        finish() {
          picker.destroy()
          picker.destroy()
          if (host.childElementCount !== 1 || host.firstElementChild !== keep) throw new Error(family + ' removed consumer DOM or retained widget DOM')
          // Retaining old DOM references must not revive destroyed widgets.
          const before = changes.count
          element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
          for (const button of element.querySelectorAll('button')) button.click()
          for (const wheel of element.querySelectorAll('.sdp-wheel')) {
            wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 48, bubbles: true, cancelable: true }))
          }
          if (changes.count !== before) throw new Error(family + ' emitted after destruction')
          outer.remove()
        },
      }
    }
  })
}

test('repeated active mount/destroy releases global listeners, observers, timers and frames immediately', async () => {
  const page = await browser.newPage({ reducedMotion: 'no-preference', timezoneId: 'UTC' })
  try {
    await fixture(page)
    const result = await page.evaluate(async () => {
      const records = []
      const frames = new Set(), timers = new Set(), observations = new Map()
      const nativeAdd = EventTarget.prototype.addEventListener
      const nativeRemove = EventTarget.prototype.removeEventListener
      const nativeFrame = window.requestAnimationFrame.bind(window)
      const nativeCancel = window.cancelAnimationFrame.bind(window)
      const nativeTimeout = window.setTimeout.bind(window)
      const nativeClear = window.clearTimeout.bind(window)
      const NativeObserver = window.ResizeObserver
      const capture = options => typeof options === 'boolean' ? options : Boolean(options?.capture)
      const external = target => target === window || target === document || target instanceof ShadowRoot || (typeof MediaQueryList !== 'undefined' && target instanceof MediaQueryList)
      const active = record => !record.removed && !record.signal?.aborted
      const count = () => ({
        listeners: records.filter(active).length,
        observations: [...observations.values()].reduce((sum, targets) => sum + targets.size, 0),
        frames: frames.size, timers: timers.size,
      })
      EventTarget.prototype.addEventListener = function(type, callback, options) {
        const result = nativeAdd.call(this, type, callback, options)
        if (callback && external(this) && !options?.signal?.aborted &&
          !records.some(record => active(record) && record.target === this && record.type === type && record.callback === callback && record.capture === capture(options))) {
          records.push({ target: this, type, callback, capture: capture(options), signal: options?.signal, removed: false })
        }
        return result
      }
      EventTarget.prototype.removeEventListener = function(type, callback, options) {
        for (const record of records) {
          if (active(record) && record.target === this && record.type === type && record.callback === callback && record.capture === capture(options)) record.removed = true
        }
        return nativeRemove.call(this, type, callback, options)
      }
      window.requestAnimationFrame = callback => {
        const id = nativeFrame(timestamp => { frames.delete(id); callback(timestamp) })
        frames.add(id); return id
      }
      window.cancelAnimationFrame = id => { frames.delete(id); nativeCancel(id) }
      window.setTimeout = (callback, delay, ...args) => {
        const id = nativeTimeout((...values) => { timers.delete(id); callback(...values) }, delay, ...args)
        timers.add(id); return id
      }
      window.clearTimeout = id => { timers.delete(id); nativeClear(id) }
      if (NativeObserver) window.ResizeObserver = class extends NativeObserver {
        observe(target, options) {
          super.observe(target, options)
          if (!observations.has(this)) observations.set(this, new Set())
          observations.get(this).add(target)
        }
        unobserve(target) { super.unobserve(target); observations.get(this)?.delete(target) }
        disconnect() { super.disconnect(); observations.delete(this) }
      }
      const failures = [], peaks = { listeners: 0, observations: 0, frames: 0, timers: 0 }
      const changes = { count: 0 }
      let cycles = 0
      try {
        for (const family of ['wheel', 'calendar', 'time', 'period-calendar', 'period-wheel', 'editable']) {
          for (let i = 0; i < 12; i++) {
            const binding = window.exercisePicker(family, [null, 'open', 'closed'][i % 3], changes)
            const before = count()
            for (const key of Object.keys(peaks)) peaks[key] = Math.max(peaks[key], before[key])
            binding.finish()
            const remaining = count()
            if (Object.values(remaining).some(Boolean)) failures.push({ family, i, remaining })
            cycles++
          }
        }
        const before = changes.count
        await new Promise(resolve => nativeTimeout(resolve, 800))
        return { cycles, failures, peaks, final: count(), lateChanges: changes.count - before }
      } finally {
        EventTarget.prototype.addEventListener = nativeAdd
        EventTarget.prototype.removeEventListener = nativeRemove
        window.requestAnimationFrame = nativeFrame
        window.cancelAnimationFrame = nativeCancel
        window.setTimeout = nativeTimeout
        window.clearTimeout = nativeClear
        window.ResizeObserver = NativeObserver
        records.length = 0
      }
    })
    console.log('Lifecycle resources:', JSON.stringify(result))
    assert.equal(result.cycles, 72)
    assert.deepEqual(result.failures, [])
    assert.deepEqual(result.final, { listeners: 0, observations: 0, frames: 0, timers: 0 })
    assert.equal(result.lateChanges, 0)
    for (const key of ['listeners', 'observations', 'frames', 'timers']) assert.ok(result.peaks[key] > 0, 'resource probe did not exercise ' + key)
  } finally { await page.close() }
})

test('Chromium DOM counters stay bounded after two batches of active lifecycle operations', { skip: (process.env.BROWSER ?? 'chromium') !== 'chromium' }, async () => {
  const page = await browser.newPage({ reducedMotion: 'no-preference', timezoneId: 'UTC' })
  try {
    await fixture(page)
    const session = await page.context().newCDPSession(page)
    const batch = async count => {
      await page.evaluate(count => {
        const changes = { count: 0 }
        const families = ['wheel', 'calendar', 'time', 'period-calendar', 'period-wheel', 'editable']
        for (let i = 0; i < count; i++) window.exercisePicker(families[i % families.length], null, changes).finish()
      }, count)
      // Let queued browser microtasks, layout notifications and aborted jobs settle.
      await page.waitForTimeout(100)
      await session.send('HeapProfiler.collectGarbage')
      await session.send('HeapProfiler.collectGarbage')
      return session.send('Memory.getDOMCounters')
    }
    const baseline = await batch(12)
    const first = await batch(60)
    const second = await batch(60)
    console.log('Chromium DOM counters:', JSON.stringify({ baseline, first, second, cycles: 132 }))
    assert.ok(second.documents <= baseline.documents + 1, 'document count grew after GC')
    assert.ok(second.nodes <= baseline.nodes + 100, 'DOM nodes grew after GC')
    assert.ok(second.jsEventListeners <= baseline.jsEventListeners + 12, 'DOM listeners grew after GC')
    await session.detach()
  } finally { await page.close() }
})


test('Chromium heap snapshots detect live picker objects and release all marked lifetime objects', { skip: (process.env.BROWSER ?? 'chromium') !== 'chromium', timeout: 120_000 }, async () => {
  const page = await browser.newPage({ reducedMotion: 'no-preference', timezoneId: 'UTC' })
  try {
    await fixture(page)
    const session = await page.context().newCDPSession(page)
    try {
      const families = ['wheel', 'calendar', 'time', 'period-calendar', 'period-wheel', 'editable']
      const result = await retentionAudit(page, session, families, 60)
      console.log('Heap retention audit:', JSON.stringify(result))
      for (const name of markerNames) {
        assert.equal(result.baseline.counts[name], 0, name + ' baseline')
        assert.equal(result.live.counts[name], families.length, name + ' positive control')
        for (const snapshot of [result.released, ...result.batches]) assert.equal(snapshot.counts[name], 0, name + ' retained after destruction')
      }
      for (const name of Object.keys(result.baseline.counts)) {
        for (const snapshot of [result.released, ...result.batches]) {
          assert.ok(snapshot.counts[name] <= result.baseline.counts[name], name + ' object count grew')
        }
      }
    } finally { await session.detach() }
  } finally { await page.close() }
})
