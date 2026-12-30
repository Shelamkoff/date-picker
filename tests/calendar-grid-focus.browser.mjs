import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const fixture = '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width: 340px"></div><button id="outside">Outside</button>'

for (const shape of ['light', 'closed', 'nested', 'frame']) {
  for (const inline of [false, true]) {
    test(`calendar grid rebuild honors surviving native focus (${shape}, inline=${inline})`, async () => {
      const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, timezoneId: 'UTC' })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      const location = new URL('calendar-grid-focus.html', url).href
      await page.route(location, route => route.fulfill({ contentType: 'text/html', body: fixture }))
      try {
        let redirected = 0, fallback = 0
        const cases = [
          ['update', 'none'], ['update', 'outside'], ['update', 'inner'], ['update', 'header'],
          ['navigate', 'outside'], ['setValue', 'outside'], ['keyboard', 'none'], ['keyboard', 'outside'],
          ...(shape === 'nested' ? [['update', 'outerHost']] : []),
        ]
        for (const [action, redirect] of cases) {
          await page.goto(location)
          await page.evaluate(async ({ shape, inline, redirect }) => {
            const { CalendarDatePicker } = await import('./dist/index.js')
            const mount = document.querySelector('#mount'), outside = document.querySelector('#outside')
            let doc = document, root = mount, inner, outerHost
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
              const outer = mount.attachShadow({ mode: 'closed' })
              root = outer
              if (shape === 'nested') {
                outerHost = doc.createElement('div')
                outerHost.tabIndex = 0
                outer.append(outerHost)
                root = outerHost.attachShadow({ mode: 'closed' })
                const sibling = doc.createElement('div')
                outer.append(sibling)
                const siblingRoot = sibling.attachShadow({ mode: 'closed' })
                inner = siblingRoot.appendChild(doc.createElement('button'))
              }
              await style(root, doc)
            }
            inner ??= root.appendChild(doc.createElement('button'))
            inner.textContent = 'Other host control'
            const host = root.appendChild(doc.createElement('div'))
            const initial = new Date(2026, 0, 15, 12)
            const changes = []
            const picker = new CalendarDatePicker(host, {
              inline, locale: 'en-US', value: initial, closeOnSelect: false,
              onChange: () => changes.push('callback'),
            })
            host.addEventListener('date-picker-change', () => changes.push('event'))
            if (!inline) picker.open()
            let blurs = 0, transferred = false
            const active = () => picker.element.getRootNode().activeElement
            const destination = redirect === 'outside' ? outside : redirect === 'inner' ? inner
              : redirect === 'header' ? picker.element.querySelector('.sdp-calendar__nav--previous')
              : redirect === 'outerHost' ? outerHost : null
            const isDestination = () => Boolean(destination && destination.getRootNode().activeElement === destination &&
              destination.ownerDocument.hasFocus())
            const read = () => ({
              blurs, transferred, destination: isDestination(), open: picker.isOpen, closed: picker.element.querySelector('.sdp-datepicker__popover').hidden,
              focus: active()?.className ?? null, ordinal: active()?.dataset.dayOrdinal ?? null,
              day: picker.value?.getDate(), month: picker.snapshot.month, changes: [...changes],
            })
            window.gridFocus = { picker, read, arm() {
              const day = picker.element.querySelector('.sdp-calendar__day[tabindex="0"]')
              day.focus()
              day.addEventListener('blur', () => {
                blurs++
                if (destination) {
                  destination.focus()
                  transferred = isDestination()
                }
              }, { once: true })
            } }
          }, { shape, inline, redirect })
          await page.waitForFunction(() => window.gridFocus.read().focus?.includes('sdp-calendar__day') || window.gridFocus.picker.isOpen)
          await page.evaluate(() => window.gridFocus.arm())
          const before = await page.evaluate(() => window.gridFocus.read())
          assert.ok(before.focus.includes('sdp-calendar__day'))
          if (action === 'keyboard') await page.keyboard.press('PageDown')
          else await page.evaluate(action => {
            const p = window.gridFocus.picker
            if (action === 'update') p.update({ locale: 'fr-FR' })
            else if (action === 'navigate') p.navigate(1)
            else p.setValue(new Date(2026, 0, 18))
          }, action)
          const immediate = await page.evaluate(() => window.gridFocus.read())
          if (redirect !== 'none' && (process.env.BROWSER ?? 'chromium') === 'chromium') {
            assert.equal(immediate.transferred, true, 'Chromium must expose the native blur handoff')
          }
          if (immediate.transferred) assert.equal(immediate.destination, true, 'Grid stole the host focus synchronously')
          if (immediate.transferred && !inline && redirect !== 'header') {
            // Inspect and assert the resulting open state even when its deferred close failed.
            await page.waitForFunction(() => !window.gridFocus.picker.isOpen, undefined, { timeout: 1000 }).catch(error => { if (error.name !== 'TimeoutError') throw error })
          }
          const after = await page.evaluate(() => window.gridFocus.read())
          const detail = `${shape} ${inline} ${action} ${redirect}: ${JSON.stringify(after)}`
          if (immediate.transferred) {
            redirected++
            assert.equal(immediate.destination && after.destination, true, detail)
            assert.equal(after.open, inline || redirect === 'header', detail)
          } else {
            fallback++
            // Some engines do not fire blur when removing a focused node,
            // or decline a cross-document focus request. In that case the
            // original grid still owns restoration.
            assert.ok(after.focus?.includes('sdp-calendar__day'), detail)
            assert.equal(after.open, true, detail)
            if (action === 'keyboard') assert.equal(Number(after.ordinal), Number(before.ordinal) + 31, detail)
            if (action === 'update') assert.equal(after.ordinal, before.ordinal, detail)
          }
          assert.equal(after.day, action === 'setValue' ? 18 : 15, detail)
          assert.equal(after.month, action === 'navigate' || action === 'keyboard' ? 2 : 1, detail)
          assert.deepEqual(after.changes, [], detail)
          await page.evaluate(() => window.gridFocus.picker.destroy())
        }
        console.log(`Calendar grid focus ${shape}/inline=${inline}: ${redirected} actual host transfers, ${fallback} normal restorations`)
        assert.deepEqual(errors, [])
      } finally { await page.close() }
    })
  }
}
