import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function fixture(page, shape) {
  const location = new URL('calendar-pointer-focus-harness.html', url).href
  await page.route(location, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><body><div id="mount" style="position:fixed;left:40px;top:50px;width:460px"></div><button id="outside" style="position:fixed;left:550px;top:50px">Outside</button><div id="blank" style="position:fixed;left:690px;top:130px;width:120px;height:120px;background:#eee"></div></body>' }))
  await page.goto(location)
  await page.evaluate(async shape => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const mount = document.querySelector('#mount')
    let root = mount
    async function shadow(parent, mode) {
      const holder = parent.appendChild(document.createElement('div'))
      const tree = holder.attachShadow({ mode })
      const style = document.createElement('link')
      style.rel = 'stylesheet'; style.href = './src/style.css'; tree.append(style)
      await new Promise(resolve => { style.onload = resolve })
      return tree
    }
    if (shape === 'nested') root = await shadow(mount, 'closed')
    const outerControl = root.appendChild(document.createElement('button'))
    outerControl.textContent = 'Outer control'
    if (shape === 'closed' || shape === 'nested') root = await shadow(root, 'closed')
    if (shape === 'open') root = await shadow(root, 'open')
    const innerControl = root.appendChild(document.createElement('button'))
    innerControl.textContent = 'Same-tree control'
    const host = root.appendChild(document.createElement('div'))
    host.style.width = '340px'
    const pointer = []
    const changes = []
    const picker = new CalendarDatePicker(host, {
      value: new Date(2026, 6, 14), closeOnSelect: false,
      onChange: (value, reason) => changes.push([value.getDate(), reason]),
    })
    host.addEventListener('date-picker-change', e => changes.push([e.detail.value.getDate(), e.detail.reason, 'event']))
    for (const type of ['pointerdown', 'pointerup', 'pointercancel']) document.addEventListener(type,
      event => pointer.push([type, event.pointerId, event.isTrusted]), true)
    const active = () => root.activeElement ?? document.activeElement
    const external = shape === 'nested' ? outerControl : shape === 'closed' || shape === 'open' ? innerControl : document.querySelector('#outside')
    const day = () => picker.element.querySelector('.sdp-calendar__day[tabindex="0"]')
    const target = () => [...picker.element.querySelectorAll('.sdp-calendar__day:not(.is-outside)')].find(button => button.textContent === '15')
    window.fixture = { picker, pointer, changes, active, external, day, target,
      point(which) {
        const element = which === 'day' ? day() : which === 'target' ? target()
          : which === 'blank' ? document.querySelector('#blank') : picker.element.querySelector('.sdp-datepicker__popover')
        const rect = element.getBoundingClientRect()
        return which === 'padding' ? { x: rect.x + 4, y: rect.y + 4 } : { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      },
      state() {
        return { open: picker.isOpen, inside: picker.element.contains(active()),
          outside: shape === 'nested' ? outerControl.getRootNode().activeElement === external : active() === external,
          hidden: picker.element.querySelector('.sdp-datepicker__popover').hidden,
          day: picker.value.getDate(), changes: [...changes] }
      },
    }
    picker.open()
  }, shape)
  await page.waitForFunction(() => window.fixture.state().inside)
}

const state = page => page.evaluate(() => window.fixture.state())
const point = (page, which) => page.evaluate(which => window.fixture.point(which), which)
const settle = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 30)))
async function down(page, which = 'day') {
  const p = await point(page, which)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
}
async function release(page, which = 'blank') {
  const p = await point(page, which)
  await page.mouse.move(p.x, p.y)
  await page.mouse.up()
  await settle(page)
}

for (const shape of ['light', 'open', 'closed', 'nested']) {
  test(`calendar pointer release reconciles deferred external focus (${shape})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await fixture(page, shape)
      await down(page)
      await page.evaluate(() => fixture.external.focus())
      await settle(page)
      assert.deepEqual(await state(page), { open: true, inside: false, outside: true, hidden: false, day: 14, changes: [] })
      await release(page)
      assert.deepEqual(await state(page), { open: false, inside: false, outside: true, hidden: true, day: 14, changes: [] })
      const pointer = await page.evaluate(() => fixture.pointer)
      assert.deepEqual(pointer.map(([type, , trusted]) => [type, trusted]), [['pointerdown', true], ['pointerup', true]])
      assert.equal(pointer[0][1], pointer[1][1])
    } finally { await page.close() }
  })

  test(`calendar pointer release preserves returning focus, blank interaction and native selection (${shape})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await fixture(page, shape)
      await down(page)
      await page.evaluate(() => { fixture.external.focus(); fixture.day().focus() })
      await release(page)
      assert.deepEqual(await state(page), { open: true, inside: true, outside: false, hidden: false, day: 14, changes: [] })
      await down(page, 'padding')
      await page.mouse.up()
      await settle(page)
      const blank = await state(page)
      assert.equal(blank.open && !blank.hidden, true)
      assert.equal(blank.day, 14)
      assert.deepEqual(blank.changes, [])
      await down(page, 'target')
      await page.mouse.up()
      await settle(page)
      const selected = await state(page)
      assert.deepEqual(selected, { open: true, inside: true, outside: false, hidden: false, day: 15,
        changes: [[15, 'select'], [15, 'select', 'event']] })
    } finally { await page.close() }
  })

  test(`a pointer release cannot dismiss a newer calendar opening (${shape})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await fixture(page, shape)
      await down(page)
      await page.evaluate(() => {
        fixture.external.focus()
        document.addEventListener('pointerup', () => { fixture.picker.close(); fixture.picker.open() }, { capture: true, once: true })
      })
      await release(page)
      assert.deepEqual(await state(page), { open: true, inside: true, outside: false, hidden: false, day: 14, changes: [] })
    } finally { await page.close() }
  })
}

test('calendar native touch cancellation reconciles deferred external focus', {
  skip: process.env.BROWSER && process.env.BROWSER !== 'chromium',
}, async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', hasTouch: true, reducedMotion: 'reduce' })
  try {
    await fixture(page, 'closed')
    const cdp = await page.context().newCDPSession(page)
    const p = await point(page, 'day')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] })
    await page.evaluate(() => fixture.external.focus())
    await settle(page)
    assert.equal((await state(page)).open, true)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await settle(page)
    assert.deepEqual(await state(page), { open: false, inside: false, outside: true, hidden: true, day: 14, changes: [] })
    const pointer = await page.evaluate(() => fixture.pointer)
    assert.deepEqual(pointer.map(([type, , trusted]) => [type, trusted]), [['pointerdown', true], ['pointercancel', true]])
    assert.equal(pointer[0][1], pointer[1][1])
  } finally { await page.close() }
})

test('an internal pointer cannot retire host focus that already belonged outside a newer opening', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await fixture(page, 'closed')
    await page.evaluate(() => {
      fixture.picker.close()
      document.querySelector('#outside').focus()
    })
    await settle(page)
    await page.evaluate(() => {
      fixture.picker.open()
      fixture.external.focus()
      fixture.picker.element.querySelector('.sdp-datepicker__popover').addEventListener('pointerdown', event => event.preventDefault(), { once: true })
    })
    await settle(page)
    assert.deepEqual(await state(page), { open: true, inside: false, outside: true, hidden: false, day: 14, changes: [] })
    await down(page, 'padding')
    await page.mouse.up()
    await settle(page)
    assert.deepEqual(await state(page), { open: true, inside: false, outside: true, hidden: false, day: 14, changes: [] })
  } finally { await page.close() }
})

test('a pointer-end callback that releases its external focus does not dismiss the calendar', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await fixture(page, 'light')
    await down(page)
    await page.evaluate(() => {
      fixture.external.focus()
      document.addEventListener('pointerup', () => fixture.external.blur(), { capture: true, once: true })
    })
    await release(page)
    assert.deepEqual(await state(page), { open: true, inside: false, outside: false, hidden: false, day: 14, changes: [] })
  } finally { await page.close() }
})

test('calendar native internal touch pan remains open without selecting a day', {
  skip: process.env.BROWSER && process.env.BROWSER !== 'chromium',
}, async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 300 }, timezoneId: 'UTC', hasTouch: true, reducedMotion: 'reduce' })
  try {
    await fixture(page, 'closed')
    const cdp = await page.context().newCDPSession(page)
    const pan = await page.evaluate(() => {
      const popup = fixture.picker.element.querySelector('.sdp-datepicker__popover')
      popup.scrollTop = 0
      const rect = popup.getBoundingClientRect()
      return { x: rect.x + rect.width * 0.6, y: rect.bottom - 20, available: popup.scrollHeight - popup.clientHeight }
    })
    assert.ok(pan.available >= 50, 'the calendar has a real native scroll region')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pan.x, y: pan.y, id: 2 }] })
    for (let distance = 15; distance <= 90; distance += 15) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pan.x, y: pan.y - distance, id: 2 }] })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForFunction(() => fixture.picker.element.querySelector('.sdp-datepicker__popover').scrollTop > 10)
    await settle(page)
    const current = await state(page)
    assert.equal(current.open && !current.hidden, true)
    assert.equal(current.day, 14)
    assert.deepEqual(current.changes, [])
    const pointer = await page.evaluate(() => fixture.pointer)
    assert.ok(pointer.some(([type, , trusted]) => type === 'pointercancel' && trusted), 'native panning canceled the active pointer')
  } finally { await page.close() }
})

test('calendar pointer release respects a focus transfer from its iframe to the parent document', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await page.goto(url)
    await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const outside = document.createElement('button')
      outside.id = 'pointer-parent'; outside.textContent = 'Parent control'
      outside.style.cssText = 'position:fixed;left:800px;top:50px;z-index:99999'
      document.body.append(outside)
      const frame = document.createElement('iframe')
      frame.style.cssText = 'position:fixed;left:40px;top:40px;width:650px;height:650px;z-index:99999;border:0'
      frame.srcdoc = '<html><head><link rel="stylesheet" href="' + new URL('./src/style.css', location.href).href + '"></head><body><div id="host" style="width:340px"></div><div id="blank" style="position:fixed;left:450px;top:80px;width:100px;height:100px;background:#eee"></div></body></html>'
      const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
      document.body.append(frame)
      await loaded
      const doc = frame.contentDocument
      const changes = [], pointer = []
      const picker = new CalendarDatePicker(doc.querySelector('#host'), {
        value: new Date(2026, 6, 14), closeOnSelect: false,
        onChange: (_, reason) => changes.push(reason),
      })
      for (const type of ['pointerdown', 'pointerup']) doc.addEventListener(type, event =>
        pointer.push([type, event.pointerId, event.isTrusted]), true)
      window.iframeFixture = { picker, outside, pointer,
        state: () => ({ open: picker.isOpen, ownerFocused: doc.hasFocus(), parentFocused: document.activeElement === outside, day: picker.value.getDate(), changes }),
        point(which) {
          const box = frame.getBoundingClientRect()
          const rect = (which === 'day' ? picker.element.querySelector('.sdp-calendar__day[tabindex="0"]') : doc.querySelector('#blank')).getBoundingClientRect()
          return { x: box.x + rect.x + rect.width / 2, y: box.y + rect.y + rect.height / 2 }
        },
      }
      picker.open()
    })
    await page.waitForFunction(() => iframeFixture.state().ownerFocused)
    const start = await page.evaluate(() => iframeFixture.point('day'))
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.evaluate(() => iframeFixture.outside.focus())
    await settle(page)
    assert.deepEqual(await page.evaluate(() => iframeFixture.state()), { open: true, ownerFocused: false, parentFocused: true, day: 14, changes: [] })
    const end = await page.evaluate(() => iframeFixture.point('blank'))
    await page.mouse.move(end.x, end.y)
    await page.mouse.up()
    await settle(page)
    assert.deepEqual(await page.evaluate(() => iframeFixture.state()), { open: false, ownerFocused: false, parentFocused: true, day: 14, changes: [] })
    const pointer = await page.evaluate(() => iframeFixture.pointer)
    assert.deepEqual(pointer.map(([type, , trusted]) => [type, trusted]), [['pointerdown', true], ['pointerup', true]])
    assert.equal(pointer[0][1], pointer[1][1])
  } finally { await page.close() }
})
