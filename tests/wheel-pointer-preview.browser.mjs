import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

async function openPage(browser, url) {
  const page = await browser.newPage({ viewport: { width: 950, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  // Keep the 700ms typing window stable while using actual trusted input.
  await page.clock.install({ time: new Date('2026-06-15T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-06-15T13:00:00Z'))
  const fixture = new URL('wheel-pointer-preview-fixture.html', url).href
  await page.route(fixture, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="en"><link rel="stylesheet" href="./src/style.css"><body></body></html>',
  }))
  await page.goto(fixture)
  return page
}

async function mount(page, { loop = false, cancelClick = false, shadow = false } = {}) {
  await page.evaluate(async ({ loop, cancelClick, shadow }) => {
    window.picker?.destroy()
    window.previewOuter?.remove()
    const { DatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    host.id = 'wheel-pointer-preview'
    host.style.cssText = 'position:fixed;top:15px;left:15px;width:340px;z-index:100'
    if (shadow) {
      const outer = document.createElement('div')
      window.previewOuter = outer
      document.body.append(outer)
      const root = outer.attachShadow({ mode: 'closed' })
      const stylesheet = document.createElement('link')
      stylesheet.rel = 'stylesheet'
      stylesheet.href = './src/style.css'
      const loaded = new Promise((resolve, reject) => {
        stylesheet.onload = resolve
        stylesheet.onerror = reject
      })
      root.append(stylesheet, host)
      await loaded
    } else {
      window.previewOuter = host
      document.body.append(host)
    }
    window.events = []
    window.changes = []
    window.picker = new DatePicker(host, { inline: true, loop, value: new Date(2026, 5, 25),
      onChange(value, reason) { changes.push([value.getDate(), reason]) },
    })
    if (cancelClick) host.addEventListener('click', event => {
      if (event.target.closest('.sdp-wheel__option')) event.preventDefault()
    }, { capture: true })
    for (const name of ['pointerdown', 'pointerup', 'pointercancel', 'click']) host.addEventListener(name, event => {
      if (name === 'pointerdown') window.previewPointerId = event.pointerId
      events.push([name, event.isTrusted, event.defaultPrevented, event.target.className])
    })
    window.wheel = host.querySelector('.sdp-wheel[aria-label="Day"]')
    window.readWheel = () => {
      const bounds = wheel.getBoundingClientRect()
      const center = (bounds.top + bounds.bottom) / 2
      const distance = option => {
        const rect = option.getBoundingClientRect()
        return Math.abs((rect.top + rect.bottom) / 2 - center)
      }
      const nearest = [...wheel.querySelectorAll('.sdp-wheel__option')]
        .reduce((best, option) => distance(option) < distance(best) ? option : best)
      return {
        value: picker.value.getDate(), centered: Number(nearest.dataset.value),
        selected: Number(wheel.querySelector('[aria-selected=true]').dataset.value),
        active: Number(wheel.getRootNode().getElementById(wheel.getAttribute('aria-activedescendant')).dataset.value),
        buffer: wheel.dataset.input ?? null, changes: [...changes], distance: distance(nearest),
      }
    }
    window.pointerPoint = blank => {
      const rect = wheel.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: blank ? rect.y + 4 : rect.y + rect.height / 2 }
    }
  }, { loop, cancelClick, shadow })
  await page.evaluate(() => wheel.focus())
  await page.clock.runFor(64)
  await page.keyboard.press('1')
  await page.clock.runFor(20)
  assert.deepEqual(await page.evaluate(() => readWheel()), {
    value: 25, centered: 1, selected: 25, active: 1, buffer: '1', changes: [], distance: 0,
  })
}

test('a late scroll notification without movement cannot commit a keyboard preview', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await openPage(browser, url)
    for (const loop of [false, true]) {
      await mount(page, { loop })
      await page.clock.runFor(64)
      await page.evaluate(() => wheel.dispatchEvent(new Event('scroll')))
      await page.clock.runFor(150)
      assert.deepEqual(await page.evaluate(() => readWheel()), {
        value: 25, centered: 1, selected: 25, active: 1, buffer: '1', changes: [], distance: 0,
      })
      await page.keyboard.press('Enter')
      assert.deepEqual(await page.evaluate(() => changes), [[1, 'select']])
    }
  } finally { await browser.close() }
})

test('nonselecting pointer gestures retire the discarded wheel preview without changing the model', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await openPage(browser, url)
    for (const loop of [false, true]) {
      for (const mode of ['blank', 'canceled', 'outside', 'ordinary']) {
        if (loop && mode === 'blank') continue
        await mount(page, { loop, cancelClick: mode === 'canceled' })
        const { x, y } = await page.evaluate(blank => pointerPoint(blank), mode === 'blank')
        if (mode === 'outside') {
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(900, 800)
          await page.mouse.up()
        } else await page.mouse.click(x, y)
        await page.clock.runFor(1000)
        const record = await page.evaluate(() => ({ wheel: readWheel(), events }))
        const expected = mode === 'ordinary' ? 1 : 25
        assert.deepEqual(record.wheel, {
          value: expected, centered: expected, selected: expected, active: expected, buffer: null,
          changes: mode === 'ordinary' ? [[1, 'select']] : [], distance: 0,
        }, `${loop ? 'looping' : 'finite'} ${mode}`)
        assert.ok(record.events.every(([, trusted]) => trusted))
        assert.ok(record.events.some(([type]) => type === 'pointerdown'))
        if (mode === 'outside') assert.ok(!record.events.some(([type]) => type === 'click'))
        if (mode === 'blank') assert.ok(record.events.some(([type, , , target]) => type === 'click' && target === 'sdp-wheel__spacer'))
        if (mode === 'canceled') assert.ok(record.events.some(([type, , canceled]) => type === 'click' && canceled))
      }
    }
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})


test('a canceled preview gesture never retires newer keyboard, wheel or native scroll work', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await openPage(browser, url)
    for (const loop of [false, true]) {
      for (const mode of ['cancel', 'keyboard', 'wheel', 'scroll']) {
        await mount(page, { loop })
        const { x, y } = await page.evaluate(() => pointerPoint(false))
        await page.mouse.move(x, y)
        await page.mouse.down()
        if (mode === 'cancel') {
          // Explicitly controlled cancellation; the surrounding down and
          // outside release are real trusted browser pointer events.
          await page.evaluate(() => wheel.dispatchEvent(new PointerEvent('pointercancel', {
            bubbles: true, composed: true, pointerId: previewPointerId, pointerType: 'mouse',
          })))
        } else if (mode === 'keyboard') {
          await page.keyboard.press('2')
          await page.clock.runFor(20)
        } else if (mode === 'wheel') {
          await page.mouse.wheel(0, 120)
          await page.clock.runFor(20)
        } else {
          await page.evaluate(() => { wheel.scrollTop += 80 })
          await page.clock.runFor(64)
        }
        await page.mouse.move(900, 800)
        await page.mouse.up()
        if (mode === 'keyboard') {
          await page.clock.runFor(64)
          assert.deepEqual(await page.evaluate(() => readWheel()), {
            value: 25, centered: 2, selected: 25, active: 2, buffer: '2', changes: [], distance: 0,
          })
          await page.keyboard.press('Enter')
        }
        await page.clock.runFor(1000)
        const expected = mode === 'cancel' ? 25 : mode === 'scroll' ? 3 : 2
        assert.deepEqual(await page.evaluate(() => readWheel()), {
          value: expected, centered: expected, selected: expected, active: expected, buffer: null,
          changes: mode === 'cancel' ? [] : [[expected, 'select']], distance: 0,
        }, `${loop ? 'looping' : 'finite'} ${mode}`)
        if (mode === 'cancel') assert.ok(await page.evaluate(() => events.some(([type, trusted]) => type === 'pointercancel' && !trusted)))
      }
    }
    await mount(page, { shadow: true, loop: true })
    const { x, y } = await page.evaluate(() => pointerPoint(false))
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(900, 800)
    await page.mouse.up()
    await page.clock.runFor(1000)
    assert.deepEqual(await page.evaluate(() => readWheel()), {
      value: 25, centered: 25, selected: 25, active: 25, buffer: null, changes: [], distance: 0,
    }, 'closed shadow pointer release')
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})

test('temporary preview gesture resources are released on disable, destruction and newer input', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await openPage(browser, url)
    await page.evaluate(() => {
      const nativeAdd = document.addEventListener
      const nativeRemove = document.removeEventListener
      const listeners = new Map([['pointerup', new Set()], ['pointercancel', new Set()]])
      document.addEventListener = function (type, callback, options) {
        listeners.get(type)?.add(callback)
        return nativeAdd.call(this, type, callback, options)
      }
      document.removeEventListener = function (type, callback, options) {
        listeners.get(type)?.delete(callback)
        return nativeRemove.call(this, type, callback, options)
      }
      const nativeSet = window.setTimeout
      const nativeClear = window.clearTimeout
      const pending = new Set()
      window.setTimeout = (callback, delay, ...args) => {
        if (delay !== 0 && delay !== 90 && delay !== 700) return nativeSet(callback, delay, ...args)
        const id = nativeSet((...values) => { pending.delete(id); callback(...values) }, delay, ...args)
        pending.add(id)
        return id
      }
      window.clearTimeout = id => { pending.delete(id); nativeClear(id) }
      window.previewResources = () => ({ listeners: [...listeners.values()].reduce((count, items) => count + items.size, 0), timers: pending.size })
    })
    for (const mode of ['disable', 'destroy', 'newer', 'destroy-after-up', 'destroy-after-touch-up']) {
      await mount(page)
      const {x,y} = await page.evaluate(() => pointerPoint(false))
      if (mode === 'destroy-after-touch-up') {
        // Controlled synthetic touch pointer events exercise the delayed
        // compatibility-click fallback without an automatic native click.
        await page.evaluate(() => wheel.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, composed: true, pointerId: 123, pointerType: 'touch',
        })))
      } else {
        await page.mouse.move(x,y)
        await page.mouse.down()
      }
      const active = await page.evaluate(() => previewResources())
      assert.equal(active.listeners, 2, mode)
      assert.equal(active.timers, 0, mode)
      if (mode === 'disable') await page.evaluate(() => picker.update({ disabled: true }))
      else if (mode === 'destroy') await page.evaluate(() => picker.destroy())
      else if (mode === 'newer') await page.keyboard.press('2')
      else {
        if (mode === 'destroy-after-touch-up') await page.evaluate(() => wheel.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, composed: true, pointerId: 123, pointerType: 'touch',
        })))
        else {
          await page.mouse.move(900,800)
          await page.mouse.up()
        }
        assert.deepEqual(await page.evaluate(() => previewResources()), { listeners: 0, timers: 1 })
        await page.evaluate(() => picker.destroy())
      }
      assert.deepEqual(await page.evaluate(() => previewResources()), { listeners: 0, timers: mode === 'newer' ? 1 : 0 }, mode)
      if (mode !== 'destroy-after-up' && mode !== 'destroy-after-touch-up') {
        await page.mouse.move(900,800)
        await page.mouse.up()
      }
      if (mode === 'newer') await page.keyboard.press('Delete')
      await page.clock.runFor(1000)
      assert.deepEqual(await page.evaluate(() => previewResources()), { listeners: 0, timers: 0 }, mode)
      if (mode === 'disable') {
        await page.evaluate(() => picker.update({ disabled: false }))
        await page.clock.runFor(64)
        assert.deepEqual(await page.evaluate(() => readWheel()), {
          value: 25, centered: 25, selected: 25, active: 25, buffer: null, changes: [], distance: 0,
        })
      }
      await page.evaluate(() => picker.destroy())
    }
  } finally { await browser.close() }
})


test('native touch taps select the previewed option and real pans still change the wheel', async t => {
  if (process.env.BROWSER && process.env.BROWSER !== 'chromium') {
    t.skip('Trusted touchscreen pan injection uses Chromium CDP')
    return
  }
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 950, height: 900 }, timezoneId: 'UTC',
      reducedMotion: 'reduce', hasTouch: true })
    const fixture = new URL('wheel-touch-preview-fixture.html', url).href
    await page.route(fixture, route => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="en"><link rel="stylesheet" href="./src/style.css"><body></body></html>',
    }))
    await page.goto(fixture)
    const client = await page.context().newCDPSession(page)
    await page.evaluate(() => {
      const nativeAdd = document.addEventListener
      const nativeRemove = document.removeEventListener
      const listeners = new Map(['pointerup','pointercancel','touchend','touchcancel'].map(type => [type, new Set()]))
      document.addEventListener = function (type, callback, options) {
        listeners.get(type)?.add(callback)
        return nativeAdd.call(this, type, callback, options)
      }
      document.removeEventListener = function (type, callback, options) {
        listeners.get(type)?.delete(callback)
        return nativeRemove.call(this, type, callback, options)
      }
      window.touchPreviewResources = () => Object.fromEntries([...listeners].map(([type, callbacks]) => [type, callbacks.size]))
    })
    const emptyResources = { pointerup: 0, pointercancel: 0, touchend: 0, touchcancel: 0 }
    const clickDelays = []
    for (const loop of [false, true]) {
      for (const mode of ['tap', 'canceled', 'pan', 'destroy']) {
        await page.evaluate(async ({ loop, mode }) => {
          window.picker?.destroy()
          document.querySelector('#touch-preview')?.remove()
          const { DatePicker } = await import('./dist/index.js')
          const host = document.createElement('div')
          host.id = 'touch-preview'
          host.style.cssText = 'position:fixed;top:200px;left:15px;width:340px;z-index:100'
          document.body.append(host)
          window.events = []
          window.changes = []
          window.picker = new DatePicker(host, { inline: true, loop, value: new Date(2026, 5, 25),
            onChange(value, reason) { changes.push([value.getDate(), reason]) },
          })
          window.wheel = host.querySelector('.sdp-wheel[aria-label="Day"]')
          if (mode === 'canceled') host.addEventListener('click', event => event.preventDefault(), { capture: true })
          for (const name of ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'click', 'scroll']) {
            wheel.addEventListener(name, event => {
              events.push([name, event.isTrusted, event.defaultPrevented, wheel.scrollTop, performance.now()])
            }, { passive: true })
          }
          window.readTouch = () => {
            const rect = wheel.getBoundingClientRect()
            const center = (rect.top + rect.bottom) / 2
            const distance = option => {
              const bounds = option.getBoundingClientRect()
              return Math.abs((bounds.top + bounds.bottom) / 2 - center)
            }
            const nearest = [...wheel.querySelectorAll('.sdp-wheel__option')]
              .reduce((best, option) => distance(option) < distance(best) ? option : best)
            return {
              value: picker.value.getDate(), centered: Number(nearest.dataset.value),
              selected: Number(wheel.querySelector('[aria-selected=true]').dataset.value),
              active: Number(document.getElementById(wheel.getAttribute('aria-activedescendant')).dataset.value),
              buffer: wheel.dataset.input ?? null, changes: [...changes], distance: distance(nearest), events: [...events],
            }
          }
          wheel.focus()
        }, { loop, mode })
        await page.waitForTimeout(100)
        await page.keyboard.press('1')
        const before = await page.evaluate(() => readTouch())
        assert.equal(before.value, 25)
        assert.equal(before.centered, 1)
        assert.equal(before.buffer, '1')
        const {x,y} = await page.evaluate(() => {
          const rect = wheel.getBoundingClientRect()
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        })
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
        assert.deepEqual(await page.evaluate(() => touchPreviewResources()), {
          pointerup: 0, pointercancel: 0, touchend: 1, touchcancel: 1,
        }, 'native touch lifecycle owns the preview gesture')
        if (mode === 'destroy') {
          await page.evaluate(() => picker.destroy())
          assert.deepEqual(await page.evaluate(() => touchPreviewResources()), emptyResources)
          await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await page.waitForTimeout(800)
          assert.deepEqual(await page.evaluate(() => ({ changes, resources: touchPreviewResources() })), { changes: [], resources: emptyResources })
          continue
        }
        if (mode === 'pan') {
          for (const delta of [15,30,50,80]) {
            await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y-delta, id: 1 }] })
            await page.waitForTimeout(25)
          }
        }
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        // Native pan inertia is host-dependent. Wait for the actual settled
        // geometry and a quiet event interval, not a fixed animation duration.
        await page.waitForFunction(mode => {
          const state = readTouch()
          const last = state.events.at(-1)?.[4] ?? performance.now()
          const action = mode === 'pan' ? state.changes.length > 0 : state.events.some(([type]) => type === 'click')
          return action && state.buffer === null && state.centered === state.value && state.distance <= 1
            && !wheel.classList.contains('is-settling') && performance.now() - last >= 160
        }, mode, { timeout: 5000 })
        const after = await page.evaluate(() => readTouch())
        assert.deepEqual(await page.evaluate(() => touchPreviewResources()), emptyResources)
        assert.equal(after.buffer, null)
        assert.equal(after.centered, after.value, JSON.stringify({ loop, mode, after }))
        assert.equal(after.selected, after.value)
        assert.equal(after.active, after.value)
        assert.ok(after.distance <= 1)
        assert.ok(after.events.every(([, trusted]) => trusted))
        assert.ok(after.events.some(([type]) => type === 'touchstart'))
        if (mode === 'tap' || mode === 'canceled') {
          assert.equal(after.value, mode === 'tap' ? 1 : 25, `${loop ? 'looping' : 'finite'} ${mode}`)
          assert.deepEqual(after.changes, mode === 'tap' ? [[1, 'select']] : [])
          const click = after.events.find(([type]) => type === 'click')
          assert.ok(click && click[2] === (mode === 'canceled'), `${loop ? 'looping' : 'finite'} native compatibility click`)
          const touchEnd = after.events.find(([type]) => type === 'touchend')
          assert.ok(touchEnd)
          clickDelays.push(Math.round(click[4] - touchEnd[4]))
        } else {
          const start = after.events.findIndex(([type]) => type === 'pointerdown')
          const startPosition = after.events[start][3]
          assert.ok(after.events.slice(start).some(([type, , , position]) => type === 'scroll' && position !== startPosition))
          assert.ok(after.events.some(([type]) => type === 'pointercancel'))
          assert.ok(after.value > 1 && after.value < 25, 'native gesture selects a new option after scrolling from its preview')
          assert.deepEqual(after.changes.at(-1), [after.value, 'select'])
        }
      }
    }
    console.log('Native touch compatibility click delays (ms):', clickDelays)
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})
