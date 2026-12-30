import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function mount(page, shape, mode) {
  const location = new URL('period-caption-precision-focus.html', url).href
  await page.route(location, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width: 350px"></div><button id="outside">Outside</button>' }))
  await page.goto(location)
  await page.evaluate(async ({ shape, mode }) => {
    const { createPeriodPicker } = await import('./dist/index.js')
    const mount = document.querySelector('#mount'), outside = document.querySelector('#outside')
    let doc = document, root = mount, outerControl
    const style = async (target, owner) => {
      const css = owner.createElement('link')
      css.rel = 'stylesheet'; css.href = new URL('./src/style.css', location.href).href
      await new Promise(resolve => { css.onload = resolve; target.append(css) })
    }
    if (shape === 'frame') {
      const frame = document.createElement('iframe')
      frame.style.cssText = 'width:500px;height:600px'
      mount.append(frame)
      doc = frame.contentDocument
      root = doc.body.appendChild(doc.createElement('div'))
      await style(doc.head, doc)
    } else if (shape === 'closed' || shape === 'nested') {
      root = mount.attachShadow({ mode: 'closed' })
      if (shape === 'nested') {
        outerControl = root.appendChild(doc.createElement('button'))
        outerControl.textContent = 'Outer control'
        root = root.appendChild(doc.createElement('div')).attachShadow({ mode: 'closed' })
      }
      await style(root, doc)
    }
    const inner = root.appendChild(doc.createElement('button'))
    inner.textContent = 'Other host control'
    const host = root.appendChild(doc.createElement('div'))
    const notifications = []
    const picker = createPeriodPicker(host, {
      view: 'calendar', precision: 'month', value: '2021-07', locale: 'en-US',
      onChange: (value, reason) => notifications.push(['callback', value, reason]),
      onSelect: value => notifications.push(['select', value]),
    })
    host.addEventListener('date-picker-change', ({ detail }) => notifications.push(['event', detail.value, detail.reason]))
    const caption = picker.element.querySelector('.sdp-calendar__caption')
    const selected = () => picker.element.querySelector('.sdp-period__cell[tabindex="0"]')
    const focused = target => Boolean(target && target.ownerDocument.hasFocus() && target.getRootNode().activeElement === target)
    const active = () => root.activeElement ?? doc.activeElement
    let blurs = 0, transferred = false, callbackError = null
    const destination = mode === 'outside' ? outside : mode === 'inner' ? inner : mode === 'outer' ? outerControl : null
    caption.addEventListener('blur', () => {
      blurs++
      try {
        if (mode === 'replace') picker.update({ precision: 'month', value: '2028-03', min: null, max: null })
        else if (mode === 'destroy') picker.destroy()
        else if (destination) {
          destination.focus()
          transferred = focused(destination)
        }
      } catch (error) { callbackError = String(error) }
    }, { once: true })
    if (mode === 'unfocused') outside.focus()
    else caption.focus()
    window.fixture = { picker, caption, notifications, selected,
      state() {
        const focus = active(), choice = selected()
        return { captionFocused: focused(caption), hidden: caption.hidden, focus: focused(choice) ? choice.value : null,
          inside: doc.hasFocus() && picker.element.contains(focus), destination: focused(destination),
          outside: focused(outside), selected: choice?.value ?? null,
          yearGrid: [...picker.element.querySelectorAll('.sdp-period__cell')].every(button => /^\d{4}$/.test(button.value)),
          available: picker.element.querySelectorAll('.sdp-period__cell:not(:disabled)').length,
          tabStops: picker.element.querySelectorAll('.sdp-period__cell[tabindex="0"]').length,
          readOnly: choice?.getAttribute('aria-disabled') === 'true',
          value: picker.value, children: host.children.length, blurs, transferred, callbackError, notifications: [...notifications] }
      },
      update() {
        picker.update({
          precision: 'year', value: mode === 'empty' ? null : '2021',
          ...(mode === 'bounded' || mode === 'empty' ? { min: '2021', max: '2021' } : {}),
          disabled: mode === 'disabled', readOnly: mode === 'readonly',
        })
      },
    }
  }, { shape, mode })
  await page.evaluate(() => new Promise(requestAnimationFrame))
}
const state = page => page.evaluate(() => fixture.state())
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

for (const shape of ['light', 'closed', 'nested', 'frame']) {
  test(`calendar period precision replacement restores retired caption focus (${shape})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      for (const mode of ['ordinary', 'bounded', 'empty', 'readonly']) {
        await mount(page, shape, mode)
        assert.equal((await state(page)).captionFocused, true, mode)
        await page.evaluate(() => fixture.update())
        await settle(page)
        const current = await state(page)
        assert.equal(current.hidden, true, mode)
        assert.equal(current.focus, '2021', mode)
        assert.equal(current.selected, '2021', mode)
        assert.equal(current.inside, true, mode)
        assert.equal(current.yearGrid && current.tabStops === 1, true, mode)
        assert.equal(current.readOnly, mode === 'readonly', mode)
        assert.equal(current.value, mode === 'empty' ? null : '2021', mode)
        assert.equal(current.callbackError, null, mode)
        assert.deepEqual(current.notifications, [], mode)
        if (mode === 'bounded' || mode === 'empty') {
          assert.equal(current.available, 1, mode)
          await page.keyboard.press('ArrowDown')
          assert.equal((await state(page)).focus, '2021', mode)
        } else {
          await page.keyboard.press('ArrowDown')
          assert.equal((await state(page)).focus, '2024', mode)
          await page.keyboard.press('Enter')
          const selected = await state(page)
          if (mode === 'readonly') {
            assert.equal(selected.value, '2021')
            assert.deepEqual(selected.notifications, [])
          } else {
            assert.equal(selected.value, '2024')
            assert.deepEqual(selected.notifications, [['callback', '2024', 'select'], ['event', '2024', 'select'], ['select', '2024']])
          }
        }
        await page.evaluate(() => fixture.picker.destroy())
      }
    } finally { await page.close() }
  })

  test(`calendar period precision replacement preserves host focus and newer actions (${shape})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      for (const mode of ['outside', 'inner', 'disabled', 'unfocused', 'replace', 'destroy', ...(shape === 'nested' ? ['outer'] : [])]) {
        await mount(page, shape, mode)
        assert.equal((await state(page)).captionFocused, mode !== 'unfocused', mode)
        await page.evaluate(() => fixture.update())
        await settle(page)
        const current = await state(page)
        const label = shape + ' ' + mode + ' ' + JSON.stringify(current)
        assert.equal(current.callbackError, null, label)
        assert.deepEqual(current.notifications, [], label)
        if (mode === 'outside' || mode === 'inner' || mode === 'outer') {
          assert.equal(current.transferred && current.destination, true, label)
          assert.equal(current.inside, false, label)
          assert.equal(current.value, '2021', label)
        } else if (mode === 'disabled' || mode === 'unfocused') {
          assert.equal(current.inside, false, label)
          if (mode === 'disabled') assert.equal(current.available, 0, label)
          else assert.equal(current.outside, true, label)
        } else if (mode === 'replace') {
          assert.equal(current.blurs, 1, label)
          assert.equal(current.hidden, false, label)
          assert.equal(current.yearGrid, false, label)
          assert.equal(current.value, '2028-03', label)
          assert.equal(current.children, 1, label)
        } else {
          assert.equal(current.blurs, 1, label)
          assert.equal(current.children, 0, label)
        }
        await page.evaluate(() => fixture.picker.destroy())
      }
    } finally { await page.close() }
  })
}
