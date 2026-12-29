import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser
let url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function check(run) {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    return await page.evaluate(run)
  } finally {
    await page.close()
  }
}

test('a bounded day wheel only consumes wheel input when it can move', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let reportSelection
    const picker = new DatePicker(host, {
      value: new Date(2026, 5, 15),
      minDate: new Date(2026, 5, 15),
      maxDate: new Date(2026, 5, 16),
      loop: false,
      onChange(value) { reportSelection?.(value.getDate()) },
    })
    try {
      picker.open()
      const days = host.querySelector('.sdp-wheel[aria-label="Day"]')
      const scroll = (deltaY, options = {}) => !days.dispatchEvent(new WheelEvent('wheel', {
        deltaY, bubbles: true, cancelable: true, ...options,
      }))
      const select = async (deltaY, deltaMode) => {
        let timeout
        const selected = new Promise((resolve, reject) => {
          reportSelection = resolve
          timeout = setTimeout(() => reject(new Error('Wheel selection did not settle')), 3000)
        })
        try {
          const consumed = scroll(deltaY, { deltaMode })
          return { consumed, day: await selected }
        }
        finally {
          clearTimeout(timeout)
          reportSelection = undefined
        }
      }

      const aboveMinimum = scroll(-120)
      const next = await select(1, WheelEvent.DOM_DELTA_LINE)
      const belowMaximum = scroll(120)
      const pinch = scroll(-120, { ctrlKey: true })
      const previous = await select(-1, WheelEvent.DOM_DELTA_PAGE)
      return { aboveMinimum, next, belowMaximum, pinch, previous }
    }
    finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, {
    aboveMinimum: false,
    next: { consumed: true, day: 16 },
    belowMaximum: false,
    pinch: false,
    previous: { consumed: true, day: 15 },
  })
})

test('failed wheel construction releases media query listeners and preserves the host', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    host.textContent = 'Existing content'
    document.body.append(host)
    const original = window.matchMedia
    let listeners = 0
    window.matchMedia = query => {
      const media = original.call(window, query)
      const add = media.addEventListener.bind(media)
      const remove = media.removeEventListener.bind(media)
      media.addEventListener = (...args) => { listeners += 1; add(...args) }
      media.removeEventListener = (...args) => { listeners -= 1; remove(...args) }
      return media
    }
    let error
    try {
      new DatePicker(host, { value: new Date(2026, 5, 15), formatValue() { throw new Error('formatter failure') } })
    } catch (caught) { error = caught.message }
    finally { window.matchMedia = original }
    return { error, listeners, content: host.innerHTML }
  })
  assert.deepEqual(result, { error: 'formatter failure', listeners: 0, content: 'Existing content' })
})

test('failed wheel opening restores the closed state and recovers after replacing a formatter', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new DatePicker(host, {
      value: new Date(2026, 5, 15),
      formatMonth(month) { if (month === 3) throw new Error('month failure'); return String(month) },
    })
    const before = host.innerHTML
    let error
    try { picker.open() } catch (caught) { error = caught.message }
    const failed = { error, isOpen: picker.isOpen, unchanged: before === host.innerHTML }
    picker.update({ formatMonth: null })
    picker.open()
    const recovered = picker.isOpen && !host.querySelector('[role="dialog"]').hidden
    picker.destroy()
    return { failed, recovered }
  })
  assert.deepEqual(result, { failed: { error: 'month failure', isOpen: false, unchanged: true }, recovered: true })
})

test('failed wheel update preserves the previous options, value and rendered controls', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new DatePicker(host, { value: new Date(2026, 5, 15), pastYears: 1, futureYears: 1 })
    picker.open()
    const beforeValue = picker.value.getTime()
    const before = JSON.stringify(picker.snapshot)
    const markup = host.innerHTML
    let error
    try {
      picker.update({ minDate: new Date(2026, 6, 1), loop: true, formatMonth() { throw new Error('update failure') } })
    } catch (caught) { error = caught.message }
    const failed = { error, value: picker.value.getTime() === beforeValue,
      snapshot: JSON.stringify(picker.snapshot) === before, markup: host.innerHTML === markup }
    picker.update({ monthDisplay: 'long' })
    const recovered = host.querySelector('.sdp-wheel[aria-label="Month"]').textContent.includes('June')
    picker.destroy()
    return { failed, recovered }
  })
  assert.deepEqual(result, { failed: { error: 'update failure', value: true, snapshot: true, markup: true }, recovered: true })
})

test('failed wheel value formatting does not commit an external value', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new DatePicker(host, {
      value: new Date(2026, 5, 15),
      formatValue(value) { if (value.getDate() === 16) throw new Error('value failure'); return String(value.getDate()) },
    })
    let error
    try { picker.setValue(new Date(2026, 5, 16)) } catch (caught) { error = caught.message }
    const state = { error, day: picker.value.getDate(), text: host.querySelector('.sdp-datepicker__value').textContent }
    picker.destroy()
    return state
  })
  assert.deepEqual(result, { error: 'value failure', day: 15, text: '15' })
})

test('wheel labels treat user strings as text and do not execute markup', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const label = '<img src=x onerror="window.__datepickerInjected=true">'
    const picker = new DatePicker(host, { value: new Date(2026, 5, 15), formatValue: () => label, formatMonth: () => label })
    picker.open()
    const safe = host.querySelectorAll('img,script').length === 0
      && host.textContent.includes(label) && window.__datepickerInjected !== true
    picker.destroy()
    return safe
  })
  assert.equal(result, true)
})

test('destroying a wheel from its formatter cannot reattach global listeners', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const tracked = new Set(['pointerdown', 'pointerup', 'pointercancel', 'resize', 'scroll'])
    let listeners = 0
    const restore = []
    for (const target of [document, window]) {
      const add = target.addEventListener
      const remove = target.removeEventListener
      target.addEventListener = function (name, ...args) { if (tracked.has(name)) listeners += 1; return add.call(this, name, ...args) }
      target.removeEventListener = function (name, ...args) { if (tracked.has(name)) listeners -= 1; return remove.call(this, name, ...args) }
      restore.push(() => { target.addEventListener = add; target.removeEventListener = remove })
    }
    let picker
    let armed = false
    try {
      picker = new DatePicker(host, {
        value: new Date(2026, 5, 15),
        formatValue(value) { if (armed) picker.destroy(); return String(value.getDate()) },
      })
      picker.open()
      armed = true
      picker.setValue(new Date(2026, 5, 16))
      picker.destroy()
      return { listeners, children: host.childElementCount, open: picker.isOpen }
    } finally { for (const reset of restore) reset() }
  })
  assert.deepEqual(result, { listeners: 0, children: 0, open: false })
})

test('a nested wheel value update wins over a stale outer prepared render', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let picker
    let armed = false
    picker = new DatePicker(host, {
      value: new Date(2026, 5, 15),
      formatValue(value) {
        if (armed) { armed = false; picker.setValue(new Date(2026, 5, 16)) }
        return String(value.getDate())
      },
    })
    armed = true
    picker.update({ placeholder: 'Updated' })
    const state = { day: picker.value.getDate(), text: host.querySelector('.sdp-datepicker__value').textContent }
    picker.destroy()
    return state
  })
  assert.deepEqual(result, { day: 16, text: '16' })
})

for (const method of ['update', 'setValue']) {
  test(`a caught nested ${method} failure does not cancel the outer wheel render`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    try {
      await page.goto(url)
      const result = await page.evaluate(async method => {
        const { DatePicker } = await import('./dist/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        let picker
        let armed = false
        picker = new DatePicker(host, {
          value: new Date(2026, 5, 15),
          formatValue(value) {
            if (armed) {
              armed = false
              try {
                if (method === 'update') picker.update({ minDate: new Date(NaN) })
                else picker.setValue(new Date(NaN))
              } catch { /* The integration handles a rejected nested change. */ }
            }
            return String(value.getDate())
          },
        })
        armed = true
        picker.setValue(new Date(2026, 5, 16))
        const result = { day: picker.value.getDate(), text: host.querySelector('.sdp-datepicker__value').textContent }
        picker.destroy()
        return result
      }, method)
      assert.deepEqual(result, { day: 16, text: '16' })
    } finally { await page.close() }
  })
}

test('a successful nested option update while opening leaves the wheels interactive', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let picker
    let armed = true
    picker = new DatePicker(host, {
      value: new Date(2026, 5, 15),
      formatMonth(month) {
        if (armed) { armed = false; picker.update({ formatMonth: null }) }
        return String(month)
      },
    })
    picker.open()
    const wheel = host.querySelector('.sdp-wheel[aria-label="Day"]')
    wheel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    const result = { day: picker.value.getDate(), open: picker.isOpen }
    picker.destroy()
    return result
  })
  assert.deepEqual(result, { day: 16, open: true })
})

test('singleton looping columns do not consume scroll and hidden parts allocate no options', async () => {
  const result = await check(async () => {
    const { DatePicker, TimePicker, createPeriodPicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const time = new TimePicker(host, { inline: true, loop: true, value: '09:30', minTime: '09:30', maxTime: '09:30', formatMonth() { throw new Error('hidden month formatted') } })
    const minute = host.querySelector('[aria-label="Minutes"]')
    const consumed = !minute.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }))
    const hiddenTime = [...host.querySelectorAll('.sdp-wheel[hidden] [role="option"]')].length
    time.destroy()
    const period = createPeriodPicker(host, { view: 'wheel', precision: 'year', value: '2026' })
    const hiddenPeriod = [...host.querySelectorAll('.sdp-wheel[hidden] [role="option"]')].length
    period.destroy(); host.remove()
    return { consumed, hiddenTime, hiddenPeriod }
  })
  assert.deepEqual(result, { consumed: false, hiddenTime: 0, hiddenPeriod: 0 })
})

test('a wheel event consumed by a host does not start a picker selection', async () => {
  const result = await check(async () => {
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const picker = new DatePicker(host, { value: new Date(2026, 5, 15), loop: false })
    try {
      picker.open()
      const days = host.querySelector('.sdp-wheel[aria-label="Day"]')
      const scroll = () => {
        days.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }))
        return days.classList.contains('is-settling')
      }
      host.addEventListener('wheel', event => event.preventDefault(), { capture: true, once: true })
      return [scroll(), scroll()]
    } finally { picker.destroy(); host.remove() }
  })
  assert.deepEqual(result, [false, true])
})

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`a responsive wheel update inside onChange cannot cancel newer wheel input (${reducedMotion})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion })
    try {
      await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="./src/style.css">' }))
      await page.goto(url)
      const result = await page.evaluate(async () => {
        const { DatePicker } = await import('./dist/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        const changes = []
        let consumed = false
        let picker, dayWheel, finish
        const selected = new Promise(resolve => { finish = resolve })
        picker = new DatePicker(host, {
          value: new Date(2026, 5, 15),
          onChange(value) {
            changes.push(value.getDate())
            if (value.getDate() === 16) {
              picker.update({ visibleRows: 7 })
              consumed = !dayWheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }))
            } else if (value.getDate() === 17) finish()
          },
        })
        try {
          picker.open()
          dayWheel = host.querySelector('.sdp-wheel[aria-label="Day"]')
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          dayWheel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
          await Promise.resolve()
          const pending = dayWheel.classList.contains('is-settling')
          let timeout
          try { await Promise.race([selected, new Promise(resolve => { timeout = setTimeout(resolve, 3000) })]) }
          finally { clearTimeout(timeout) }
          return { consumed, pending, changes, day: picker.value.getDate() }
        } finally { picker.destroy(); host.remove() }
      })
      assert.deepEqual(result, { consumed: true, pending: true, changes: [16, 17], day: 17 })
    } finally { await page.close() }
  })
}
