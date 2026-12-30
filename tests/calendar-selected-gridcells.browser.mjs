import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

async function openPage(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
  const fixture = new URL('calendar-selected-gridcells-fixture.html', url).href
  await page.route(fixture, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><body></body>',
  }))
  await page.goto(fixture)
  return page
}

async function mount(page, mode, outside, pending = false) {
  await page.evaluate(async ({ mode, outside, pending }) => {
    window.picker?.destroy()
    document.querySelector('#selected-cell-host')?.remove()
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    host.id = 'selected-cell-host'
    host.style.cssText = 'position:fixed;left:15px;top:15px;width:650px;z-index:100'
    document.body.append(host)
    const start = new Date(2026, 6, 29), end = new Date(2026, 7, 3)
    const value = mode === 'single' ? start : mode === 'range' ? { start, end: pending ? null : end } : [start, end]
    window.changes = []
    const text = date => date?.toISOString().slice(0, 10) ?? null
    const dates = value => value instanceof Date ? [text(value)] : Array.isArray(value) ? value.map(text) : [text(value.start), text(value.end)]
    window.picker = new CalendarDatePicker(host, { inline: true, months: 2, showOutsideDays: outside, mode, value,
      onChange(value, reason) { changes.push([dates(value), reason]) },
    })
    window.readCells = () => {
      const grids = [...host.querySelectorAll('.sdp-calendar__grid')].filter(grid => grid.getClientRects().length)
      const cells = grids.flatMap(grid => [...grid.querySelectorAll('[role=gridcell]')])
      const represented = cell => cell.firstElementChild && cell.firstElementChild.getAttribute('aria-hidden') !== 'true'
      return {
        grids: grids.length, cells: cells.length,
        selected: cells.filter(cell => cell.getAttribute('aria-selected') === 'true' && represented(cell))
          .map(cell => cell.firstElementChild.getAttribute('aria-label')),
        phantom: cells.filter(cell => !represented(cell) && cell.getAttribute('aria-selected') === 'true').length,
        placeholderSelectionAttributes: cells.filter(cell => !represented(cell) && cell.hasAttribute('aria-selected')).length,
        blank: cells.filter(cell => !represented(cell)).length,
        value: dates(picker.value), changes: [...changes],
      }
    }
  }, { mode, outside, pending })
  await page.waitForFunction(() => readCells().grids === 2)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function resize(page, width, expectedGrids) {
  await page.locator('#selected-cell-host').evaluate((host, width) => { host.style.width = width + 'px' }, width)
  await page.waitForFunction(expected => readCells().grids === expected, expectedGrids)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function assertAccessibleSelection(page, count, label) {
  const value = await page.evaluate(() => readCells())
  assert.equal(value.phantom, 0, label + ' has selected unrepresented gridcells')
  assert.equal(value.placeholderSelectionAttributes, 0, label + ' placeholders have no selection semantics')
  assert.equal(value.selected.length, count, label + ' visible selected dates')
  assert.equal(new Set(value.selected).size, count, label + ' unique visible selected date labels')
  const ax = await page.locator('#selected-cell-host').ariaSnapshot()
  assert.equal(ax.split('\n').filter(line => line.trim() === '- gridcell [selected]').length, 0,
    label + ' accessibility tree must not announce selected empty gridcells')
  assert.equal(ax.split('\n').filter(line => /gridcell.*\[selected\]/.test(line)).length, count,
    label + ' accessibility tree selected count')
  return value
}

test('outside-day placeholders never announce duplicate or invisible selected dates', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await openPage(browser, url)
    for (const mode of ['single','range','multiple']) for (const outside of [true,false]) {
      await mount(page, mode, outside)
      const wideCount = mode === 'single' ? 1 : mode === 'range' ? 6 : 2
      const narrowCount = mode === 'range' ? (outside ? 4 : 3) : 1
      const wide = await assertAccessibleSelection(page, wideCount, mode + '/' + outside + ' wide')
      assert.ok(wide.blank > 0, 'test must include placeholder cells')
      assert.deepEqual(wide.changes, [])
      await resize(page, 280, 1)
      const narrow = await assertAccessibleSelection(page, narrowCount, mode + '/' + outside + ' narrow')
      assert.deepEqual(narrow.value, wide.value)
      assert.deepEqual(narrow.changes, [])
      await resize(page,650,2)
      const expanded = await assertAccessibleSelection(page,wideCount,mode+'/'+outside+' expanded')
      assert.deepEqual(expanded.value,wide.value)
      assert.deepEqual(expanded.changes,[])
      assert.equal(expanded.cells,wide.cells,'preserve calendar grid geometry')
    }
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})


test('range previews and commits expose only visible represented dates across responsive grids', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await openPage(browser, url)
    await mount(page, 'range', true, true)
    const pending = await assertAccessibleSelection(page, 1, 'pending wide range')
    assert.deepEqual(pending.value, ['2026-07-29', null])
    const host = page.locator('#selected-cell-host')
    const endpoint = host.locator('.sdp-calendar__grid--next').getByRole('button', { name: 'Monday, August 3, 2026', exact: true })
    await endpoint.hover()
    assert.ok(await endpoint.evaluate(button => button.classList.contains('is-preview')))
    const preview = await assertAccessibleSelection(page, 1, 'uncommitted wide preview')
    assert.deepEqual(preview.value, pending.value)
    assert.deepEqual(preview.changes, [])
    await endpoint.click()
    const committed = await assertAccessibleSelection(page,6,'committed wide range')
    assert.deepEqual(committed.value,['2026-07-29','2026-08-03'])
    assert.deepEqual(committed.changes,[[['2026-07-29','2026-08-03'],'select']])
    await resize(page,280,1)
    const narrow = await assertAccessibleSelection(page,4,'committed collapsed range')
    const augustFirst = host.getByRole('button', { name: 'Saturday, August 1, 2026', exact: true })
    assert.equal(await augustFirst.count(),1)
    assert.equal(await augustFirst.evaluate(button => button.parentElement.getAttribute('aria-selected')), 'true')
    assert.deepEqual(narrow.value,committed.value)
    await resize(page,650,2)
    const expanded = await assertAccessibleSelection(page,6,'committed expanded range')
    assert.deepEqual(expanded.value,committed.value)
    assert.deepEqual(expanded.changes,committed.changes)
    await page.evaluate(() => picker.update({ showOutsideDays: false }))
    await assertAccessibleSelection(page,6,'wide with blank outside placeholders')
    await resize(page,280,1)
    const blankOutside = await assertAccessibleSelection(page,3,'collapsed with blank outside placeholders')
    assert.deepEqual(blankOutside.value,committed.value)
    assert.deepEqual(blankOutside.changes,committed.changes)
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})

test('single-month navigation does not select a blank cell for a hidden outside date', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await openPage(browser, url)
    await mount(page, 'single', false)
    await page.evaluate(() => picker.update({ months: 1 }))
    await page.waitForFunction(() => readCells().grids === 1)
    const before = await assertAccessibleSelection(page,1,'original selected month')
    const host = page.locator('#selected-cell-host')
    await host.getByRole('button',{name:'Next month',exact:true}).click()
    const hidden = await assertAccessibleSelection(page,0,'selected date outside the visible month')
    assert.deepEqual(hidden.value,before.value)
    assert.deepEqual(hidden.changes,[])
    await page.evaluate(() => picker.update({ showOutsideDays: true }))
    const visible = await assertAccessibleSelection(page,1,'selected date represented as an outside day')
    assert.deepEqual(visible.value,before.value)
    assert.deepEqual(visible.changes,[])
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})
