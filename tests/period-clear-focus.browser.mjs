import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

async function mount(page, shape, precision, mode) {
  const location = new URL('period-clear-focus.html', url).href
  await page.route(location, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width: 350px"></div><button id="outside">Outside</button>' }))
  await page.goto(location)
  await page.evaluate(async ({ shape, precision, mode }) => {
    const { createPeriodPicker } = await import('./dist/index.js')
    const mount = document.querySelector('#mount'), outside = document.querySelector('#outside')
    let doc = document, root = mount, outer, frame
    const style = async (target, owner) => {
      const css = owner.createElement('link')
      css.rel = 'stylesheet'; css.href = new URL('./src/style.css', location.href).href
      await new Promise(resolve => { css.onload = resolve; target.append(css) })
    }
    if (shape === 'frame') {
      frame = document.createElement('iframe')
      frame.style.cssText = 'width:500px;height:600px'
      mount.append(frame)
      doc = frame.contentDocument
      root = doc.body.appendChild(doc.createElement('div'))
      await style(doc.head, doc)
    } else if (shape === 'closed' || shape === 'nested') {
      root = mount.attachShadow({ mode: 'closed' })
      if (shape === 'nested') {
        outer = root.appendChild(doc.createElement('button'))
        outer.textContent = 'Outer control'
        root = root.appendChild(doc.createElement('div')).attachShadow({ mode: 'closed' })
      }
      await style(root, doc)
    }
    const inner = root.appendChild(doc.createElement('button'))
    inner.textContent = 'Other host control'
    const host = root.appendChild(doc.createElement('div'))
    const notifications = [], oldValue = precision === 'month' ? '2021-07' : '1997'
    const replacement = precision === 'month' ? '2028-03' : '2028'
    const focused = target => Boolean(target && target.ownerDocument.hasFocus() && target.getRootNode().activeElement === target)
    const destination = mode === 'outer' ? outer : mode === 'inner' ? inner : outside
    const picker = createPeriodPicker(host, {
      view: 'calendar', precision, value: oldValue, locale: 'en-US', clearable: true,
      ...(mode === 'bounded' ? { min: oldValue, max: oldValue } : {}),
      onChange: (value, reason) => {
        notifications.push(['callback', value, reason])
        if (mode === 'callback' && reason === 'clear') destination.focus()
      },
      onSelect: value => notifications.push(['select', value]),
    })
    host.addEventListener('date-picker-change', ({ detail }) => notifications.push(['event', detail.value, detail.reason]))
    const clear = picker.element.querySelector('.sdp-period__clear')
    const selected = () => picker.element.querySelector('.sdp-period__cell[tabindex="0"]')
    let blurs = 0, transferred = false, callbackError = null, trusted = null
    clear.addEventListener('click', event => { trusted = event.isTrusted }, { capture: true })
    clear.addEventListener('blur', () => {
      blurs++
      try {
        if (mode === 'replace') picker.update({ value: replacement })
        else if (mode === 'destroy') picker.destroy()
        else if (['outside','inner','outer'].includes(mode)) {
          destination.focus()
          transferred = focused(destination)
        }
      } catch (error) { callbackError = String(error) }
    }, { once: true })
    if (mode === 'unfocused') outside.focus()
    else clear.focus()
    window.fixture = {
      picker, state() {
        const choice = selected()
        return { value: picker.value, clearFocused: focused(clear), disabled: clear.disabled, hidden: clear.hidden,
          focus: focused(choice) ? choice.value : null, selected: choice?.value ?? null,
          destination: focused(destination), children: host.children.length, blurs, transferred, callbackError, trusted,
          notifications: [...notifications] }
      },
      clickPoint() {
        const rect = clear.getBoundingClientRect(), offset = frame?.getBoundingClientRect()
        return { x: rect.x + rect.width / 2 + (offset ? offset.x + frame.clientLeft : 0),
          y: rect.y + rect.height / 2 + (offset ? offset.y + frame.clientTop : 0) }
      },
      run() {
        if (mode === 'hide') picker.update({ clearable: false })
        else if (mode === 'readonly') picker.update({ readOnly: true })
        else if (mode === 'disabled') picker.update({ disabled: true })
        else if (mode === 'bounds') picker.update(precision === 'month' ? { min: '2021-09' } : { min: '1999' })
        else picker.setValue(null)
      },
    }
  }, { shape, precision, mode })
  await page.evaluate(() => new Promise(requestAnimationFrame))
}
const state = page => page.evaluate(() => fixture.state())
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const emptyNotifications = [['callback', null, 'clear'], ['event', null, 'clear']]

for (const shape of ['light', 'closed', 'nested', 'frame']) {
  test(`calendar period Clear maintains keyboard continuity (${shape})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' })
    try {
      for (const precision of ['month', 'year']) {
        for (const mode of ['ordinary', 'bounded', 'click']) {
          await mount(page, shape, precision, mode)
          assert.equal((await state(page)).clearFocused, true)
          if (mode === 'click') {
            const point = await page.evaluate(() => fixture.clickPoint())
            await page.mouse.click(point.x, point.y)
          } else await page.keyboard.press('Enter')
          await settle(page)
          const current = await state(page)
          const first = mode === 'bounded' ? precision === 'month' ? '2021-07' : '1997' : precision === 'month' ? '2021-01' : '1993'
          const next = mode === 'bounded' ? first : precision === 'month' ? '2021-04' : '1996'
          const detail = `${shape} ${precision} ${mode}: ${JSON.stringify(current)}`
          assert.equal(current.value, null, detail)
          assert.equal(current.trusted, true, detail)
          assert.equal(current.disabled, true, detail)
          assert.deepEqual(current.notifications, emptyNotifications, detail)
          assert.equal(current.focus, first, detail)
          await page.keyboard.press('ArrowDown')
          await page.keyboard.press('Enter')
          const selected = await state(page)
          assert.equal(selected.value, next, detail)
          assert.deepEqual(selected.notifications, [...emptyNotifications,
            ['callback', next, 'select'], ['event', next, 'select'], ['select', next]], detail)
          await page.evaluate(() => fixture.picker.destroy())
        }
      }
    } finally { await page.close() }
  })

  test(`calendar period Clear retirement preserves host focus and newer actions (${shape})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' })
    try {
      for (const precision of ['month','year']) {
        for (const mode of ['outside','inner','callback','replace','destroy','unfocused','disabled','readonly','hide','bounds','programmatic',...(shape === 'nested' ? ['outer'] : [])]) {
          await mount(page, shape, precision, mode)
          assert.equal((await state(page)).clearFocused, mode !== 'unfocused', mode)
          if (mode === 'callback') await page.keyboard.press('Enter')
          else await page.evaluate(() => fixture.run())
          await settle(page)
          const current = await state(page)
          const detail = `${shape} ${precision} ${mode}: ${JSON.stringify(current)}`
          assert.equal(current.callbackError, null, detail)
          assert.deepEqual(current.notifications, mode === 'callback' ? emptyNotifications : [], detail)
          if (['outside','inner','outer'].includes(mode)) {
            if ((process.env.BROWSER ?? 'chromium') === 'chromium') assert.equal(current.transferred && current.destination, true, detail)
            else if (current.transferred) assert.equal(current.destination, true, detail)
            else assert.equal(current.focus, current.selected, detail)
          } else if (mode === 'unfocused' || mode === 'callback') assert.equal(current.destination, true, detail)
          else if (mode === 'replace') {
            if ((process.env.BROWSER ?? 'chromium') === 'chromium' || current.blurs) {
              assert.equal(current.value, precision === 'month' ? '2028-03' : '2028', detail)
              assert.equal(current.disabled, false, detail)
            }
          } else if (mode === 'destroy') {
            if ((process.env.BROWSER ?? 'chromium') === 'chromium' || current.blurs) assert.equal(current.children, 0, detail)
          } else if (mode === 'disabled') assert.equal(current.focus, null, detail)
          else {
            assert.equal(current.focus, current.selected, detail)
            assert.ok(current.focus, detail)
            if (mode === 'bounds') assert.equal(current.focus, precision === 'month' ? '2021-09' : '1999', detail)
          }
          await page.evaluate(() => fixture.picker.destroy())
        }
      }
    } finally { await page.close() }
  })
}
