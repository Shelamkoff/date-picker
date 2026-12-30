import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('queued initial focus belongs only to the latest direct open and its original focus owner', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    const fixture = new URL('./open-focus.html', url).href
    await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount"></div>' }))
    await page.goto(fixture)
    for (const family of ['wheel', 'calendar']) for (const tree of ['light', 'closed', 'nested']) {
      for (const mode of ['ordinary', 'outside', 'inside', 'callback', 'reopen', 'reopen-ordinary', 'outer-redirect', 'outer-ordinary']) await t.test([family, tree, mode].join(':'), async () => {
        const result = await page.evaluate(async ({ family, tree, mode }) => {
          const { DatePicker, CalendarDatePicker } = await import('./dist/index.js')
          const container = document.createElement('div')
          document.querySelector('#mount').append(container)
          const outer = tree === 'light' ? container : container.attachShadow({ mode: 'closed' })
          const outside = document.createElement('button')
          outside.textContent = 'Outside'
          const outsideStart = document.createElement('button')
          outsideStart.textContent = 'Previous outside focus'
          outer.append(outside, outsideStart)
          const innerHost = document.createElement('div')
          outer.append(innerHost)
          const inner = tree === 'nested' ? innerHost.attachShadow({ mode: 'closed' }) : outer
          if (tree !== 'light') {
            const css = await (await fetch('./src/style.css')).text()
            const style = document.createElement('style'); style.textContent = css; inner.prepend(style)
          }
          const host = document.createElement('div')
          host.style.width = '350px'; inner.append(host)
          let picker, run = false, didCallback = false
          const formatValue = date => {
            if (run && !didCallback && picker.isOpen) {
              didCallback = true
              if (mode === 'reopen' || mode === 'reopen-ordinary') {
                picker.close(); picker.open()
              }
              if (mode === 'callback' || mode === 'reopen') outside.focus()
            }
            return date.toISOString().slice(0, 10)
          }
          const Picker = family === 'wheel' ? DatePicker : CalendarDatePicker
          picker = new Picker(host, { value: new Date(2026, 6, 14), formatValue })
          const localFocus = () => tree === 'light' ? document.activeElement : inner.activeElement
          const outerFocus = () => tree === 'light' ? document.activeElement : outer.activeElement
          const alternative = () => family === 'wheel'
            ? host.querySelector('[role=listbox][aria-label=Month]')
            : host.querySelector('.sdp-calendar__nav--next')
          const outsideEvents = []
          outside.addEventListener('focusin', event => outsideEvents.push(event.isTrusted))
          if (mode.startsWith('outer-')) outsideStart.focus()
          else picker.focus()
          run = ['callback', 'reopen', 'reopen-ordinary'].includes(mode)
          try {
            picker.open()
            if (mode === 'outside' || mode === 'outer-redirect') outside.focus()
            if (mode === 'inside') alternative().focus()
            await new Promise(resolve => setTimeout(resolve, 70))
            return {
              open: picker.isOpen,
              inside: picker.element.contains(localFocus()),
              outside: outerFocus() === outside,
              alternative: localFocus() === alternative(),
              didCallback,
              outsideEvents,
            }
          } finally { picker.destroy(); container.remove() }
        }, { family, tree, mode })
        const redirected = ['outside', 'callback', 'reopen', 'outer-redirect'].includes(mode)
        // Moving focus out of the popup is allowed to close it. More recent
        // inside focus must survive the old initial-focus microtask as well.
        assert.deepEqual(result, {
          open: !redirected || mode === 'outer-redirect', inside: !redirected, outside: redirected,
          alternative: mode === 'inside', didCallback: ['callback', 'reopen', 'reopen-ordinary'].includes(mode),
          outsideEvents: redirected ? [true] : [],
        })
      })
    }
  } finally { await browser.close() }
})
