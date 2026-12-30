import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

test('editable popup stays anchored when a containing closed shadow tree scrolls', async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.style.cssText = 'position:fixed;top:20px;left:100px'
      document.body.append(host)
      const root = host.attachShadow({ mode: 'closed' })
      root.innerHTML = '<div id="scroll" style="height:300px;width:500px;overflow:auto"><div style="height:180px"></div><div id="mount" style="width:300px"></div><div style="height:700px"></div></div>'
      const style = document.createElement('style')
      style.textContent = await (await fetch('./src/style.css')).text()
      root.prepend(style)
      const picker = createDatePickerInput(root.querySelector('#mount'), { view: 'time', value: '10:15' })
      const panel = picker.element.querySelector('[role=dialog]')
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const gap = () => Math.round(panel.getBoundingClientRect().top - picker.input.getBoundingClientRect().bottom)
      try {
        picker.open()
        await frame()
        const initial = gap()
        root.querySelector('#scroll').scrollTop = 90
        await frame()
        const following = gap()
        return { initial, following, open: picker.input.getAttribute('aria-expanded') }
      } finally { picker.destroy(); host.remove() }
    })
    assert.deepEqual(result, { initial: 7, following: 7, open: 'true' })
  } finally { await page.close() }
})

test('nested shadow popup follows both outer and inner scrollers, including after reopening', async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 1000 }, timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.style.cssText = 'position:fixed;top:20px;left:100px'
      document.body.append(host)
      const outer = host.attachShadow({ mode: 'closed' })
      outer.innerHTML = '<div id="scroll" style="height:450px;width:500px;overflow:auto"><div style="height:80px"></div><div id="host"></div><div style="height:700px"></div></div>'
      const inner = outer.querySelector('#host').attachShadow({ mode: 'closed' })
      inner.innerHTML = '<div id="scroll" style="height:220px;width:400px;overflow:auto"><div style="height:90px"></div><div id="mount" style="width:300px"></div><div style="height:700px"></div></div>'
      const style = document.createElement('style')
      style.textContent = await (await fetch('./src/style.css')).text()
      inner.prepend(style)
      const picker = createDatePickerInput(inner.querySelector('#mount'), { view: 'calendar', value: new Date(2026, 6, 14) })
      const panel = picker.element.querySelector('[role=dialog]')
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const gap = () => Math.round(panel.getBoundingClientRect().top - picker.input.getBoundingClientRect().bottom)
      const before = picker.value.getTime()
      try {
        picker.open(); await frame()
        outer.querySelector('#scroll').scrollTop = 40
        await frame()
        const followingOuter = gap()
        inner.querySelector('#scroll').scrollTop = 45
        await frame()
        const followingInner = gap()
        picker.close()
        outer.querySelector('#scroll').scrollTop = 60
        await frame()
        picker.open()
        await frame()
        inner.querySelector('#scroll').scrollTop = 65
        await frame()
        return { followingOuter, followingInner, reopened: gap(), selectionUnchanged: picker.value.getTime() === before }
      } finally { picker.destroy(); host.remove() }
    })
    assert.deepEqual(result, { followingOuter: 7, followingInner: 7, reopened: 7, selectionUnchanged: true })
  } finally { await page.close() }
})

for (const family of ['wheel', 'calendar']) {
  test(`${family} viewport placement changes side when its closed shadow ancestor scrolls`, async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    try {
      await page.goto(url)
      const result = await page.evaluate(async family => {
        const { DatePicker, CalendarDatePicker } = await import('./dist/index.js')
        const host = document.createElement('div')
        host.style.cssText = 'position:fixed;top:0;left:100px'
        document.body.append(host)
        const root = host.attachShadow({ mode: 'closed' })
        root.innerHTML = '<div id="scroll" style="height:850px;width:500px;overflow:auto"><div style="height:690px"></div><div id="mount" style="width:300px"></div><div style="height:1100px"></div></div>'
        const style = document.createElement('style')
        style.textContent = await (await fetch('./src/style.css')).text()
        root.prepend(style)
        const Picker = family === 'wheel' ? DatePicker : CalendarDatePicker
        const picker = new Picker(root.querySelector('#mount'), { value: new Date(2026, 6, 14) })
        const panel = picker.element.querySelector('[role=dialog]')
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const read = () => {
          const anchor = picker.element.getBoundingClientRect()
          const popup = panel.getBoundingClientRect()
          return { side: popup.bottom < anchor.top ? 'above' : popup.top > anchor.bottom ? 'below' : 'overlap',
            anchorTop: Math.round(anchor.top), popupTop: Math.round(popup.top), popupBottom: Math.round(popup.bottom) }
        }
        try {
          root.querySelector('#scroll').scrollTop = 570
          await frame()
          picker.open()
          await frame()
          const initial = read()
          root.querySelector('#scroll').scrollTop = 0
          await frame()
          const following = read()
          return { initial, following, open: picker.isOpen }
        } finally { picker.destroy(); host.remove() }
      }, family)
      assert.equal(result.initial.side, 'below', JSON.stringify(result))
      assert.equal(result.following.side, 'above', JSON.stringify(result))
      assert.ok(result.following.popupTop >= 0 && result.following.popupBottom <= 900, JSON.stringify(result))
      assert.equal(result.open, true)
    } finally { await page.close() }
  })
}
