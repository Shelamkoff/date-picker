import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const fixture = '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width: 350px"></div><button id="outside">Outside</button>'

for (const shape of ['light', 'closed', 'nested', 'frame']) {
  test(`period wheel precision replacement respects current native focus and lifetime (${shape})`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const location = new URL('period-replace-focus.html', url).href
    await page.route(location, route => route.fulfill({ contentType: 'text/html', body: fixture }))
    try {
      let redirects = 0, reentries = 0
      for (const precision of ['month', 'year']) {
        for (const mode of ['ordinary', 'outside', 'inner', 'new', 'replace', 'destroy', 'unfocused', 'disabled', 'readonly', ...(shape === 'nested' ? ['outerHost'] : [])]) {
          await page.goto(location)
          const result = await page.evaluate(async ({ shape, precision, mode }) => {
            const { createPeriodPicker } = await import('./dist/index.js')
            const mount = document.querySelector('#mount'), outside = document.querySelector('#outside')
            let doc = document, root = mount, outerHost
            const style = async (target, owner) => {
              const css = owner.createElement('link')
              css.rel = 'stylesheet'
              css.href = new URL('./src/style.css', location.href).href
              await new Promise(resolve => { css.onload = resolve; target.append(css) })
            }
            if (shape === 'frame') {
              const frame = document.createElement('iframe')
              frame.style.cssText = 'width: 500px; height: 600px'
              mount.append(frame)
              doc = frame.contentDocument
              root = doc.body.appendChild(doc.createElement('div'))
              await style(doc.head, doc)
            } else if (shape === 'closed' || shape === 'nested') {
              root = mount.attachShadow({ mode: 'closed' })
              if (shape === 'nested') {
                outerHost = doc.createElement('div')
                outerHost.tabIndex = 0
                root.append(outerHost)
                root = outerHost.attachShadow({ mode: 'closed' })
              }
              await style(root, doc)
            }
            const inner = root.appendChild(doc.createElement('button'))
            inner.textContent = 'Other host control'
            const host = root.appendChild(doc.createElement('div'))
            const notifications = []
            const oldValue = precision === 'month' ? '2026-07' : '2026'
            const newPrecision = precision === 'month' ? 'year' : 'month'
            const newValue = newPrecision === 'year' ? '2027' : '2027-08'
            const latestValue = precision === 'month' ? '2028-03' : '2028'
            const picker = createPeriodPicker(host, {
              view: 'wheel', precision, value: oldValue, locale: 'en-US',
              onChange: (value, reason) => notifications.push(['callback', value, reason]),
              onSelect: value => notifications.push(['select', value]),
            })
            host.addEventListener('date-picker-change', ({ detail }) => notifications.push(['event', detail.value, detail.reason]))
            const old = picker.element
            const oldWheel = old.querySelector(`[role="listbox"][aria-label="${precision === 'month' ? 'Month' : 'Year'}"]`)
            const currentWheel = () => picker.element.querySelector(`[role="listbox"][aria-label="${newPrecision === 'month' ? 'Month' : 'Year'}"]`)
            const isFocused = target => Boolean(target && target.ownerDocument.hasFocus() && target.getRootNode().activeElement === target)
            if (mode === 'unfocused') outside.focus()
            else picker.focus()
            const initiallyFocused = isFocused(oldWheel)
            let blurs = 0, transferred = false, callbackError = null
            let destination
            oldWheel.addEventListener('blur', () => {
              blurs++
              try {
                if (mode === 'replace') picker.update({ precision, value: latestValue })
                else if (mode === 'destroy') picker.destroy()
                else {
                  destination = mode === 'outside' ? outside : mode === 'inner' ? inner
                    : mode === 'outerHost' ? outerHost : mode === 'new'
                      ? picker.element.querySelector('[aria-label="Year"]') : null
                  destination?.focus()
                  transferred = isFocused(destination)
                }
              } catch (error) { callbackError = String(error) }
            }, { once: true })
            let error = null
            try {
              picker.update({ precision: newPrecision, value: newValue, disabled: mode === 'disabled', readOnly: mode === 'readonly' })
            } catch (caught) { error = String(caught) }
            const result = {
              mode, precision, initiallyFocused, blurs, transferred, callbackError, error,
              retired: !old.isConnected, children: host.children.length, value: picker.value,
              destination: isFocused(destination), focus: isFocused(currentWheel()),
              outside: isFocused(outside), widgetFocused: Boolean(picker.element.getRootNode().activeElement && picker.element.contains(picker.element.getRootNode().activeElement)),
              notifications: [...notifications], newValue, latestValue,
            }
            if (mode === 'ordinary') window.periodFocus = { picker, notifications, host }
            else picker.destroy()
            return result
          }, { shape, precision, mode })
          const detail = `${shape} ${precision} ${mode}: ${JSON.stringify(result)}`
          assert.equal(result.initiallyFocused, mode !== 'unfocused', detail)
          assert.equal(result.error, null, detail)
          assert.equal(result.callbackError, null, detail)
          assert.equal(result.retired, true, detail)
          assert.deepEqual(result.notifications, [], detail)
          const chromium = (process.env.BROWSER ?? 'chromium') === 'chromium'
          if (['outside', 'inner', 'new', 'outerHost'].includes(mode)) {
            if (chromium) assert.equal(result.transferred, true, detail)
            if (result.transferred) {
              redirects++
              assert.equal(result.destination, true, detail)
            } else assert.equal(result.focus, true, detail)
          } else if (mode === 'replace' || mode === 'destroy') {
            if (chromium) assert.equal(result.blurs, 1, detail)
            if (result.blurs) {
              reentries++
              assert.equal(result.children, mode === 'destroy' ? 0 : 1, detail)
              assert.equal(result.value, mode === 'replace' ? result.latestValue : result.newValue, detail)
            } else {
              assert.equal(result.children, 1, detail)
              assert.equal(result.value, result.newValue, detail)
              assert.equal(result.focus, true, detail)
            }
          } else {
            assert.equal(result.children, 1, detail)
            assert.equal(result.value, result.newValue, detail)
            if (mode === 'ordinary') {
              assert.equal(result.focus, true, detail)
              await page.keyboard.press('ArrowDown')
              const selected = await page.evaluate(() => {
                const { picker, notifications } = window.periodFocus
                const value = picker.value
                picker.destroy()
                return { value, notifications }
              })
              const next = precision === 'month' ? '2028' : '2027-09'
              assert.deepEqual(selected, { value: next, notifications: [
                ['callback', next, 'select'], ['select', next], ['event', next, 'select'],
              ] }, detail)
            } else if (mode === 'unfocused') assert.equal(result.outside, true, detail)
            else assert.equal(result.widgetFocused, false, detail)
          }
        }
      }
      console.log(`Period replacement ${shape}: ${redirects} actual host transfers, ${reentries} actual reentries`)
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}
