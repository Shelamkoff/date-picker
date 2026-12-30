import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url
before(async () => { ({ browser, url } = await launchTestBrowser()) })
after(async () => { await browser?.close() })

const initial = '2026-07-25T00:00:00.000Z'
const fixture = '<!doctype html><link rel="stylesheet" href="./src/style.css"><div id="mount" style="width:340px"></div><button id="outside" style="position:fixed;right:15px;top:15px">Outside</button>'

async function openPage(page) {
  const location = new URL('calendar-retired-nav.html', url).href
  await page.unroute(location)
  await page.route(location, route => route.fulfill({ contentType: 'text/html', body: fixture }))
  await page.goto(location)
}

async function mount(page, { shape = 'light', inline = false, focus = 'caption', redirect = 'none', action = 'none' } = {}) {
  await openPage(page)
  await page.evaluate(async ({ shape, inline }) => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const mount = document.querySelector('#mount'), outside = document.querySelector('#outside')
    let doc = document, root = mount, inner, outerHost
    async function style(target, owner) {
      const css = owner.createElement('link'); css.rel = 'stylesheet'
      css.href = new URL('./src/style.css', location.href).href
      await new Promise(resolve => { css.onload = resolve; target.append(css) })
    }
    if (shape === 'frame') {
      const frame = mount.appendChild(document.createElement('iframe')); frame.style.cssText = 'width:500px;height:600px'
      doc = frame.contentDocument; root = doc.body.appendChild(doc.createElement('div'))
      await style(doc.head, doc)
    } else if (shape === 'closed' || shape === 'nested') {
      const outer = mount.attachShadow({ mode: 'closed' }); root = outer
      if (shape === 'nested') {
        outerHost = outer.appendChild(doc.createElement('div')); outerHost.tabIndex = 0
        root = outerHost.attachShadow({ mode: 'closed' })
        const sibling = outer.appendChild(doc.createElement('div'))
        inner = sibling.attachShadow({ mode: 'closed' }).appendChild(doc.createElement('button'))
      }
      await style(root, doc)
    }
    inner ??= root.appendChild(doc.createElement('button')); inner.textContent = 'Other host control'
    const host = root.appendChild(doc.createElement('div'))
    const changes = []
    const picker = new CalendarDatePicker(host, { inline, locale: 'en-US', value: new Date(2026, 6, 25),
      monthYearNavigation: true, closeOnSelect: false, onChange: (value, reason) => changes.push([value.toISOString(), reason]) })
    host.addEventListener('date-picker-change', event => changes.push([event.detail.value.toISOString(), event.detail.reason]))
    if (!inline) picker.open()
    const active = () => picker.element.getRootNode().activeElement
    const caption = () => picker.element.querySelector('.sdp-calendar__header > .sdp-calendar__caption')
    window.fixture = { picker, host, outside, inner, outerHost, doc, changes, active, caption, blurs: 0, transferred: false }
  }, { shape, inline })
  await page.evaluate(() => fixture.caption().focus())
  if (focus !== 'caption') await page.keyboard.press('Enter')
  if (focus === 'year') {
    await page.evaluate(() => fixture.picker.element.querySelector('.sdp-period .sdp-calendar__caption').focus())
    await page.keyboard.press('Enter')
  }
  if (focus === 'back') await page.evaluate(() => fixture.picker.element.querySelector('.sdp-calendar__back').focus())
  await page.evaluate(({ redirect, action }) => {
    const f = fixture, old = f.active()
    f.old = old
    const target = redirect === 'outside' ? f.outside : redirect === 'inner' ? f.inner : redirect === 'outer' ? f.outerHost
      : redirect === 'header' ? f.picker.element.querySelector('.sdp-calendar__nav--previous') : null
    f.target = target
    const focused = () => Boolean(target && target.getRootNode().activeElement === target && target.ownerDocument.hasFocus())
    f.isTarget = focused
    old.addEventListener('blur', () => {
      f.blurs++
      if (action === 'close') f.picker.close()
      else if (action === 'disable') f.picker.update({ disabled: true })
      else if (action === 'newer') f.picker.update({ monthYearNavigation: true, locale: 'fr-FR' })
      else if (action === 'newer-period') { f.picker.update({ monthYearNavigation: true, locale: 'fr-FR' }); f.caption().click() }
      else if (action === 'destroy') f.picker.destroy()
      if (target) { target.focus(); f.transferred = focused() }
    }, { once: true })
  }, { redirect, action })
}

function state(page) {
  return page.evaluate(() => {
    const f = fixture, p = f.picker, active = f.active()
    return { open: p.isOpen, focus: active?.className ?? null, day: active?.dataset.dayOrdinal ?? null,
      oldFocus: active === f.old, target: f.isTarget(), transferred: f.transferred, blurs: f.blurs,
      navVisible: !f.caption().hidden, period: Boolean(p.element.querySelector('.sdp-period')),
      attached: p.element.isConnected, value: p.value?.toISOString(), month: p.snapshot.month, changes: [...f.changes] }
  })
}

test('removing a focused calendar navigation caption does not close the active popup or strand focus', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await mount(page)
    assert.match((await state(page)).focus, /sdp-calendar__caption/)
    await page.evaluate(() => fixture.picker.update({ monthYearNavigation: false }))
    await page.waitForTimeout(40)
    const result = await state(page)
    assert.equal(result.open, true)
    assert.match(result.focus, /sdp-calendar__day/)
    assert.equal(result.oldFocus, false)
    assert.equal(result.navVisible, false)
    assert.equal(result.period, false)
    assert.equal(result.value, initial)
    assert.deepEqual(result.changes, [])
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter')
    const chosen = await state(page)
    assert.equal(chosen.value, '2026-07-26T00:00:00.000Z')
    assert.deepEqual(chosen.changes, [['2026-07-26T00:00:00.000Z', 'select'], ['2026-07-26T00:00:00.000Z', 'select']])
  } finally { await page.close() }
})

for (const shape of ['light', 'closed', 'nested', 'frame']) for (const inline of [false, true]) {
  test(`retired calendar caption/month/year/back focus is restored only when lost (${shape}, inline=${inline})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce', viewport: { width: 1100, height: 800 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    try {
      for (const focus of ['caption', 'period', 'year', 'back']) {
        await mount(page, { shape, inline, focus })
        const before = await state(page)
        assert.equal(before.oldFocus, true)
        assert.equal(before.period, focus !== 'caption')
        assert.match(before.focus, focus === 'caption' ? /sdp-calendar__caption/ : focus === 'back' ? /sdp-calendar__back/ : /sdp-period__cell/)
        await page.evaluate(() => fixture.picker.update({ monthYearNavigation: false }))
        await page.waitForTimeout(40)
        const result = await state(page)
        const message = `${shape}/${inline}/${focus} ${JSON.stringify(result)}`
        assert.equal(result.open, true, message)
        assert.match(result.focus, /sdp-calendar__day/, message)
        assert.equal(result.oldFocus, false, message)
        assert.equal(Number(result.day), Date.UTC(2026, 6, 25) / 86_400_000, message)
        assert.equal(result.navVisible, false, message)
        assert.equal(result.period, false, message)
        assert.equal(result.value, initial, message)
        assert.equal(result.month, 7, message)
        assert.deepEqual(result.changes, [], message)
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter')
        const chosen = await state(page)
        assert.equal(chosen.value, '2026-07-26T00:00:00.000Z', message)
        assert.deepEqual(chosen.changes, [['2026-07-26T00:00:00.000Z', 'select'], ['2026-07-26T00:00:00.000Z', 'select']], message)
      }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}

for (const shape of ['light', 'closed', 'nested', 'frame']) for (const inline of [false, true]) {
  test(`retiring internal navigation honors native host focus transfers (${shape}, inline=${inline})`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce', viewport: { width: 1100, height: 800 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    try {
      const moves = [['caption', 'outside'], ['period', 'header'], ['year', 'inner'], ['back', 'outside'],
        ...(shape === 'nested' ? [['back', 'outer']] : [])]
      for (const [focus, redirect] of moves) {
        await mount(page, { shape, inline, focus, redirect })
        await page.evaluate(() => fixture.picker.update({ monthYearNavigation: false }))
        await page.waitForTimeout(50)
        const result = await state(page)
        const message = `${shape}/${inline}/${focus}/${redirect} ${JSON.stringify(result)}`
        if ((process.env.BROWSER ?? 'chromium') === 'chromium') assert.equal(result.transferred, true, message)
        if (result.transferred) {
          assert.equal(result.target, true, message)
          assert.equal(result.open, inline || redirect === 'header', message)
        } else {
          // Engines may not deliver a blur on hidden/removed nodes; when no
          // native host transfer occurs the ordinary calendar fallback owns it.
          assert.match(result.focus, /sdp-calendar__day/, message)
          assert.equal(result.open, true, message)
        }
        assert.equal(result.navVisible, false, message)
        assert.equal(result.period, false, message)
        assert.equal(result.value, initial, message)
        assert.deepEqual(result.changes, [], message)
      }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}

for (const focus of ['caption', 'period', 'back']) {
  test(`retirement of ${focus} cannot overwrite a newer blur-owned update, close, disable or destroy`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    try {
      for (const action of ['newer', 'close', 'disable', 'destroy']) {
        const redirect = action === 'newer' ? 'header' : 'outside'
        await mount(page, { focus, action, redirect })
        await page.evaluate(() => fixture.picker.update({ monthYearNavigation: false }))
        await page.waitForTimeout(40)
        const result = await state(page)
        const message = `${focus}/${action}: ${JSON.stringify(result)}`
        if ((process.env.BROWSER ?? 'chromium') === 'chromium') assert.equal(result.transferred, true, message)
        if (result.transferred) {
          assert.equal(result.target, true, message)
          assert.equal(result.open, action === 'newer', message)
          if (action === 'newer') {
            assert.equal(result.navVisible, true, message)
            assert.equal(result.period, false, message)
            assert.match(await page.evaluate(() => fixture.caption().textContent), /Juillet/i, message)
          }
          assert.equal(result.attached, action !== 'destroy', message)
        } else {
          assert.equal(result.open, true, message)
          assert.match(result.focus, /sdp-calendar__day/, message)
        }
        assert.equal(result.value, initial, message)
        assert.deepEqual(result.changes, [], message)
      }
      assert.deepEqual(errors, [])
    } finally { await page.close() }
  })
}

test('a period chooser reopened from retirement blur keeps its own subtree and focus', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  try {
    for (const focus of ['caption', 'period', 'back']) {
      await mount(page, { focus, action: 'newer-period' })
      await page.evaluate(() => { fixture.previousPeriod = fixture.picker.element.querySelector('.sdp-period') })
      await page.evaluate(() => fixture.picker.update({ monthYearNavigation: false }))
      await page.waitForTimeout(40)
      const result = await state(page)
      const message = `${focus}: ${JSON.stringify(result)}`
      if ((process.env.BROWSER ?? 'chromium') === 'chromium') assert.equal(result.blurs, 1, message)
      if (result.blurs) {
        assert.equal(result.open, true, message)
        assert.equal(result.period, true, message)
        assert.match(result.focus, /sdp-period__cell/, message)
        assert.equal(result.navVisible, true, message)
        const ownership = await page.evaluate(() => ({
          distinct: fixture.picker.element.querySelector('.sdp-period') !== fixture.previousPeriod,
          count: fixture.picker.element.querySelectorAll('.sdp-period').length,
          expanded: fixture.caption().getAttribute('aria-expanded'),
        }))
        assert.deepEqual(ownership, { distinct: true, count: 1, expanded: 'true' }, message)
        assert.match(await page.evaluate(() => fixture.active().textContent), /Juillet/i, message)
      } else {
        assert.equal(result.open, true, message)
        assert.equal(result.period, false, message)
        assert.match(result.focus, /sdp-calendar__day/, message)
      }
      assert.equal(result.value, initial, message)
      assert.deepEqual(result.changes, [], message)
    }
    assert.deepEqual(errors, [])
  } finally { await page.close() }
})

test('removing navigation uses the available calendar grid when all dates and arrows are unavailable', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    await openPage(page)
    await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const date = new Date(2026, 6, 25), host = document.querySelector('#mount')
      window.picker = new CalendarDatePicker(host, { value: null, minDate: date, maxDate: date, now: () => date,
        disabledDate: () => true, monthYearNavigation: true, showToday: false, clearable: false })
      picker.open()
    })
    const caption = page.locator('#mount .sdp-calendar__header > .sdp-calendar__caption')
    await caption.focus()
    await page.evaluate(() => picker.update({ monthYearNavigation: false }))
    await page.waitForTimeout(40)
    const grid = await page.evaluate(() => ({
      open: picker.isOpen, focus: document.activeElement?.getAttribute('role'), value: picker.value,
      enabledDays: picker.element.querySelectorAll('.sdp-calendar__day:not(:disabled)').length,
      enabledArrows: picker.element.querySelectorAll('.sdp-calendar__nav:not(:disabled)').length,
    }))
    assert.deepEqual(grid, { open: true, focus: 'grid', value: null, enabledDays: 0, enabledArrows: 0 })
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => picker.isOpen), false)
    assert.equal(await page.locator('#mount .sdp-datepicker__trigger').evaluate(element => element === document.activeElement), true)
  } finally { await page.close() }
})

test('intentional disable and ordinary day focus are not mistaken for retiring enabled navigation', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', reducedMotion: 'reduce' })
  try {
    for (const inline of [false, true]) {
      await mount(page, { inline, focus: 'period' })
      await page.evaluate(() => fixture.picker.update({ monthYearNavigation: false, disabled: true }))
      await page.waitForTimeout(40)
      const disabled = await state(page)
      assert.equal(disabled.open, inline)
      assert.doesNotMatch(disabled.focus ?? '', /sdp-calendar__day|sdp-period__cell/)
      assert.equal(disabled.period, false)
      assert.equal(disabled.value, initial)
      assert.deepEqual(disabled.changes, [])
      assert.equal(await page.evaluate(() => fixture.picker.element.classList.contains('is-disabled')), true)
      await mount(page, { inline })
      await page.evaluate(() => fixture.picker.element.querySelector('.sdp-calendar__day[tabindex="0"]').focus())
      const before = await state(page)
      await page.evaluate(() => fixture.picker.update({ monthYearNavigation: false }))
      await page.waitForTimeout(40)
      const after = await state(page)
      assert.equal(after.open, true)
      assert.equal(after.day, before.day)
      assert.equal(after.value, initial)
      assert.deepEqual(after.changes, [])
    }
  } finally { await page.close() }
})
