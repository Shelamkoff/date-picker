import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'
let browser,url
before(async()=>{({browser,url}=await launchTestBrowser())})
after(async()=>{await browser?.close()})
test('period views share bounds, precision updates and atomic validation',async()=>{
 const page=await browser.newPage({timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {createPeriodPicker}=await import('./dist/index.js')
    const host=document.createElement('div');document.body.append(host)
    const rows=[]
    for(const view of ['calendar','wheel']){
      const picker=createPeriodPicker(host,{view,precision:'month',min:'2026-01',max:'2026-12',value:'2026-07'})
      const errors=[]
      for(const action of [()=>picker.setValue('2027-01'),()=>picker.update({value:'2025-12'}),()=>picker.update({locale:'invalid_locale'})]){
        try{action();errors.push(false)}catch(e){errors.push(e instanceof RangeError)}
      }
      const preserved=picker.value
      picker.update({min:'2026-08'})
      const cleared=picker.value
      picker.update({precision:'year',min:'2020',max:'2030',value:'2027'})
      const switched=picker.value
      picker.destroy();picker.destroy()
      rows.push({view,errors,preserved,cleared,switched,children:host.children.length})
    }
    host.remove();return rows
  })
  for(const row of result)assert.deepEqual(row,{view:row.view,errors:[true,true,true],preserved:'2026-07',cleared:null,switched:'2027',children:0})
 }finally{await page.close()}
})
test('period wheel emits onSelect and excludes years outside its text domain',async()=>{
 const page=await browser.newPage({timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {createPeriodPicker}=await import('./dist/index.js')
    const host=document.createElement('div');document.body.append(host)
    const events=[]
    const picker=createPeriodPicker(host,{view:'wheel',precision:'year',value:'9998',onChange:(v,r)=>events.push([v,r]),onSelect:v=>events.push([v,'selected'])})
    const wheel=host.querySelector('[role="listbox"][aria-label="Year"]')
    const years=[...wheel.querySelectorAll('[role="option"]')].map(e=>Number(e.textContent))
    wheel.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))
    const value=picker.value
    picker.destroy();host.remove();return {value,events,max:Math.max(...years)}
  })
  assert.deepEqual(result,{value:'9999',events:[['9999','select'],['9999','selected']],max:9999})
 }finally{await page.close()}
})

test('time and period DOM events use public values rather than internal Date objects', async () => {
 const page=await browser.newPage({timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {TimePicker,createPeriodPicker,CalendarDatePicker}=await import('./dist/index.js')
    const host=document.createElement('div');document.body.append(host)
    const events=[];host.addEventListener('date-picker-change',event=>events.push(event.detail))
    const time=new TimePicker(host,{inline:true,value:'09:30'})
    host.querySelector('[aria-label="Minutes"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))
    time.destroy()
    const period=createPeriodPicker(host,{view:'calendar',precision:'month',value:'2026-07'})
    host.querySelector('button[value="2026-08"]').click()
    period.destroy()
    const wheel=createPeriodPicker(host,{view:'wheel',precision:'year',value:'2026'})
    host.querySelector('[aria-label="Year"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))
    wheel.destroy()
    const calendar=new CalendarDatePicker(host,{inline:true,monthYearNavigation:true,value:new Date(2026,6,14)})
    host.querySelector('.sdp-calendar__caption').click()
    host.querySelector('button[value="2026-08"]').click()
    calendar.destroy();host.remove();return events
  })
  assert.deepEqual(result,[{value:'09:31',reason:'select'},{value:'2026-08',reason:'select'},{value:'2027',reason:'select'}])
 }finally{await page.close()}
})

test('both period views capture structural construction and update options once before validation', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createPeriodPicker } = await import('./dist/index.js')
      const host = document.body.appendChild(document.createElement('div'))
      const rows = []
      for (const view of ['calendar', 'wheel']) {
        const changes = []
        const reads = { view: 0, change: 0, select: 0, initial: 0, value: 0, min: 0 }
        const config = Object.assign(Object.create({
          get onSelect() { reads.select++; return value => changes.push([value, 'selected']) },
        }), { precision: 'month', min: '2026-01', max: '2026-12' })
        Object.defineProperties(config, {
          view: { enumerable: true, get() { reads.view++; return view } },
          value: { enumerable: true, get() { return ++reads.initial === 1 ? '2026-07' : '2027-01' } },
          onChange: {
            enumerable: true, configurable: true,
            get() {
              reads.change++
              delete this.onChange
              return (value, reason) => changes.push([value, reason])
            },
          },
        })
        const picker = createPeriodPicker(host, config)
        try {
          const patch = Object.create({
            get min() { reads.min++; return '2026-08' },
          })
          Object.defineProperty(patch, 'value', {
            enumerable: true,
            get() { return ++reads.value === 1 ? '2026-08' : '2027-01' },
          })
          picker.update(patch)
          const updated = picker.value
          let rejected = false
          try { picker.update({ value: '2027-01', max: '2026-09' }) }
          catch (error) { rejected = error instanceof RangeError }
          const preserved = picker.value
          picker.setValue('2026-11') // The invalid patch's max must not be adopted.
          picker.setValue('2026-08')
          let constrained = false
          try { picker.setValue('2026-07') }
          catch (error) { constrained = error instanceof RangeError }
          if (view === 'calendar') host.querySelector('button[value="2026-09"]').click()
          else host.querySelector('[role="listbox"][aria-label="Month"]').dispatchEvent(new KeyboardEvent('keydown', {
            key: 'ArrowDown', bubbles: true, cancelable: true,
          }))
          rows.push({ view, reads, updated, rejected, preserved, constrained, selected: picker.value, changes })
        } finally { picker.destroy() }
      }
      host.remove()
      return rows
    })
    for (const row of result) assert.deepEqual(row, {
      view: row.view, reads: { view: 1, change: 1, select: 1, initial: 1, value: 1, min: 1 },
      updated: '2026-08', rejected: true, preserved: '2026-08', constrained: true,
      selected: '2026-09', changes: [['2026-09', 'select'], ['2026-09', 'selected']],
    })
  } finally { await page.close() }
})

test('keyboard navigation retains focus at calendar and period bounds without selecting a value', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1000, height: 800 } })
  try {
    await page.goto(url)
    const results = []
    for (const family of ['calendar-inline', 'calendar-popup', 'period-month', 'period-year', 'embedded-period']) {
      for (const direction of ['next', 'previous']) {
        for (const mode of ['boundary', 'nonterminal', 'redirect']) {
          const boundary = mode !== 'nonterminal'
          await page.evaluate(async ({ family, boundary }) => {
            const { CalendarDatePicker, createPeriodPicker } = await import('./dist/index.js')
            const host = document.createElement('section')
            host.id = 'navigation-focus-fixture'
            host.style.position = 'relative'
            const outside = document.createElement('button')
            outside.id = 'navigation-focus-outside'
            outside.textContent = 'Outside'
            document.body.append(host, outside)
            const changes = []
            const onChange = (value, reason) => changes.push(['callback', value, reason])
            host.addEventListener('date-picker-change', event => changes.push(['event', event.detail]))
            let picker
            if (family === 'period-month' || family === 'period-year') {
              picker = family === 'period-month'
                ? createPeriodPicker(host, { precision: 'month', value: '2026-06', min: boundary ? '2025-01' : '2024-01', max: boundary ? '2027-12' : '2028-12', onChange })
                : createPeriodPicker(host, { precision: 'year', value: '2026', min: boundary ? '2009' : '2000', max: boundary ? '2040' : '2060', onChange })
            } else {
              const embedded = family === 'embedded-period'
              picker = new CalendarDatePicker(host, {
                inline: family === 'calendar-inline', monthYearNavigation: embedded,
                value: new Date(2026, 1, 14), now: () => new Date(2026, 1, 14),
                minDate: embedded ? new Date(boundary ? 2025 : 2024, 0, 1) : new Date(2026, boundary ? 0 : -1, 1),
                maxDate: embedded ? new Date(boundary ? 2027 : 2028, 11, 31) : new Date(2026, boundary ? 2 : 3, 30),
                onChange,
              })
              if (family !== 'calendar-inline') picker.open()
            }
            globalThis.navigationFocusFixture = { picker, host, outside, changes, initialValue: String(picker.value) }
          }, { family, boundary })
          const root = page.locator('#navigation-focus-fixture')
          if (family === 'embedded-period') await root.locator('.sdp-calendar__caption').click()
          // Popup initial-focus work is asynchronous. Start each real keyboard
          // interaction from the intended header after its view has settled.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
          const header = root.locator(`${family === 'embedded-period' ? '.sdp-period ' : ''}.sdp-calendar__nav--${direction}`)
          await header.focus()
          await header.evaluate((nav, redirect) => {
            const fixture = globalThis.navigationFocusFixture
            fixture.nav = nav
            fixture.wasFocused = document.activeElement === nav
            fixture.wasEnabled = !nav.disabled
            if (redirect) nav.addEventListener('blur', () => fixture.outside.focus(), { once: true })
          }, mode === 'redirect')
          await page.keyboard.press('Enter')
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
          const receipt = await page.evaluate(({ family, mode }) => {
            const { picker, host, nav, outside, changes, initialValue, wasFocused, wasEnabled } = globalThis.navigationFocusFixture
            const active = document.activeElement
            return {
              wasFocused, wasEnabled, disabled: nav.disabled,
              sameHeader: active === nav, inside: host.contains(active),
              enabledFocus: active instanceof HTMLButtonElement && !active.disabled,
              outside: active === outside,
              open: family.startsWith('period-') ? true : picker.isOpen,
              valueUnchanged: String(picker.value) === initialValue, notifications: changes.length,
              mode,
            }
          }, { family, mode })
          results.push({ family, direction, mode, ...receipt })
          if (mode === 'boundary' && receipt.inside && receipt.enabledFocus) {
            // Focus goes to a real selectable cell, not merely an inert
            // container. A second trusted Enter must complete a selection.
            await page.keyboard.press('Enter')
            if (family === 'embedded-period') {
              const navigationOnly = await page.evaluate(() => {
                const { picker, host, changes } = globalThis.navigationFocusFixture
                return picker.isOpen && host.contains(document.activeElement) && changes.length === 0
              })
              assert.equal(navigationOnly, true, 'Selecting an embedded month only navigates')
              await page.keyboard.press('Enter')
            }
            const selection = await page.evaluate(() => {
              const { picker, changes, initialValue } = globalThis.navigationFocusFixture
              return { changed: String(picker.value) !== initialValue, notifications: changes.map(entry => entry[0]) }
            })
            assert.deepEqual(selection, { changed: true, notifications: ['callback', 'event'] },
              `Selection after boundary navigation: ${family} ${direction}`)
          }
          await page.evaluate(() => {
            const { picker, host, outside } = globalThis.navigationFocusFixture
            picker.destroy(); host.remove(); outside.remove()
            delete globalThis.navigationFocusFixture
          })
        }
      }
    }
    for (const result of results) {
      const { family, direction, mode } = result
      const redirect = mode === 'redirect'
      const boundary = mode !== 'nonterminal'
      assert.deepEqual(result, {
        family, direction, mode, wasFocused: true, wasEnabled: true, disabled: boundary,
        sameHeader: !boundary, inside: !redirect, enabledFocus: true, outside: redirect,
        open: !(redirect && (family === 'calendar-popup' || family === 'embedded-period')),
        valueUnchanged: true, notifications: 0,
      }, JSON.stringify(result))
    }
  } finally { await page.close() }
})
