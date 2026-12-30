import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { launchTestBrowser } from './browser-support.mjs'

let browser, url, page
before(async () => {
  const env = await launchTestBrowser()
  browser = env.browser
  url = env.url
  page = await browser.newPage({ viewport: { width: 1200, height: 900 }, timezoneId: 'UTC' })
  await page.goto(url)
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto' })
})
after(async () => { await browser?.close() })

test('two-month range shares selection and period navigation, then releases its owned subtree', async () => {
  await page.evaluate(async () => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    host.id = 'extended-calendar'
    host.style.width = '720px'
    const keep = document.createElement('span')
    keep.textContent = 'Keep'
    host.append(keep)
    document.body.append(host)
    window.extendedCalendar = new CalendarDatePicker(host, {
      mode: 'range', inline: true, months: 2, monthYearNavigation: true,
      locale: 'en-US', now: () => new Date(2026, 11, 15, 12),
    })
  })
  const host = page.locator('#extended-calendar')
  await expect(host.locator('.sdp-calendar__grid--next')).toBeVisible()
  await expect(host.locator('.sdp-calendar__caption')).toContainText('December')
  await expect(host.locator('.sdp-calendar__title--next')).toContainText('January')
  await host.locator('.sdp-calendar__grid').first().locator('.sdp-calendar__day:not(.is-outside)').filter({ hasText: /^28$/ }).click()
  const end = host.locator('.sdp-calendar__grid--next .sdp-calendar__day:not(.is-outside)').filter({ hasText: /^4$/ })
  await end.hover()
  await expect(host.locator('.sdp-calendar__grid--next .sdp-calendar__day.is-preview').first()).toBeVisible()
  await end.click()
  assert.deepEqual(await page.evaluate(() => {
    const v = window.extendedCalendar.value
    return [v.start.getFullYear(), v.start.getMonth()+1, v.start.getDate(), v.end.getFullYear(), v.end.getMonth()+1, v.end.getDate()]
  }), [2026, 12, 28, 2027, 1, 4])
  await host.locator('.sdp-calendar__caption').click()
  await expect(host.locator('.sdp-period')).toBeVisible()
  await host.locator('.sdp-calendar__back').click()
  await expect(host.locator('.sdp-calendar__grid').first()).toBeVisible()
  await host.evaluate(el => { el.style.width = '280px' })
  await expect(host.locator('.sdp-calendar__grid--next')).toBeHidden()
  await expect(host.locator('.sdp-calendar__grid').first()).toBeVisible()
  await host.evaluate(el => { el.style.width = '720px' })
  await expect(host.locator('.sdp-calendar__grid--next')).toBeVisible()
  await page.evaluate(() => window.extendedCalendar.update({ months: 1 }))
  await expect(host.locator('.sdp-calendar__grid--next')).toBeHidden()
  await page.evaluate(() => window.extendedCalendar.destroy())
  await expect(host).toHaveText('Keep')
})

test('time, period and editable input exports mount, update and clean up', async () => {
  const result = await page.evaluate(async () => {
    const { TimePicker, createPeriodPicker, createDatePickerInput } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    const time = new TimePicker(host, { value: '09:30', minuteStep: 15, inline: true })
    const period = createPeriodPicker(host, { value: '2026-07', precision: 'month' })
    const input = createDatePickerInput(host, { view: 'time', value: '10:15', options: { minuteStep: 15 } })
    time.setValue('10:45')
    period.setValue('2026-11')
    input.value = '11:30'
    const values = [time.value, period.value, input.value, input.input.value]
    input.destroy(); period.destroy(); time.destroy()
    const children = host.childElementCount
    host.remove()
    return { values, children }
  })
  assert.deepEqual(result, { values: ['10:45', '2026-11', '11:30', '11:30'], children: 0 })
})

test('responsive calendar repairs the roving tab stop when the focused second month collapses', async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.style.width = '620px'
      document.body.prepend(host)
      const picker = new CalendarDatePicker(host, { inline: true, months: 2, mode: 'range', value: { start: new Date(2026, 6, 14), end: null } })
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await frame()
      const second = host.querySelector('.sdp-calendar__grid--next')
      const button = second.querySelector('button:not(:disabled):not(.is-outside)')
      button.focus()
      const focusedSecond = second.contains(document.activeElement)
      host.style.width = '280px'
      await frame()
      await frame()
      const visibleTabStops = [...host.querySelectorAll('button[data-day-ordinal][tabindex="0"]')].filter(button => button.getClientRects().length && !button.disabled)
      const result = { focusedSecond, secondHidden: !second.getClientRects().length, tabStops: visibleTabStops.length, focusVisible: Boolean(document.activeElement?.getClientRects().length) }
      picker.destroy(); host.remove()
      return result
    })
    assert.deepEqual(result, { focusedSecond: true, secondHidden: true, tabStops: 1, focusVisible: true })
  } finally { await page.close() }
})

test('calendar reuses locale weekday/date formatters across navigation and updates localized labels', async () => {
  const page = await browser.newPage({ timezoneId: 'Pacific/Apia' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      const Original = Intl.DateTimeFormat
      let constructors = 0
      Intl.DateTimeFormat = new Proxy(Original, {
        construct(target, args, newTarget) {
          if (args[1]?.weekday || args[1]?.dateStyle === 'full') constructors++
          return Reflect.construct(target, args, newTarget)
        },
      })
      let picker
      try {
        picker = new CalendarDatePicker(host, { inline: true, months: 2, locale: 'en-US', weekStartsOn: 1, value: new Date(2026, 6, 14) })
        const initial = constructors
        const title = host.querySelector('.sdp-calendar__day.is-selected').getAttribute('aria-label')
        for (let i = 0; i < 12; i++) picker.navigate(1)
        const afterNavigation = constructors
        picker.update({ locale: 'ru-RU', weekStartsOn: 0 })
        const russian = host.querySelector('[role="columnheader"]').getAttribute('aria-label')
        const afterLocale = constructors
        picker.update({ weekStartsOn: 1 })
        const monday = host.querySelector('[role="columnheader"]').getAttribute('aria-label')
        return {initial, afterNavigation, afterLocale, afterWeekStart: constructors, title, russian, monday}
      } finally { picker?.destroy(); host.remove(); Intl.DateTimeFormat = Original }
    })
    assert.deepEqual(result, {initial:3, afterNavigation:3, afterLocale:6, afterWeekStart:6, title:'Tuesday, July 14, 2026', russian:'вс', monday:'пн'})
  } finally { await page.close() }
})

test('time updates preserve captured constraints and the latest reentrant configuration',async()=>{
 const page=await browser.newPage({timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {TimePicker,createDatePickerInput}=await import('./dist/index.js')
    const host=document.createElement('div');document.body.append(host)
    const options={minTime:'09:00',value:'10:00',inline:true}
    const time=new TimePicker(host,options)
    options.minTime='11:00';time.update({pickerLabel:'New label'})
    const mutation=time.value
    let nested=false
    time.update({formatValue(value){
      if(!nested){nested=true;time.update({minTime:'12:00',formatValue:null})}
      return value
    }})
    const afterNested=time.value
    time.update({pickerLabel:'Changed'});time.setValue('10:30')
    const afterLater=time.value
    time.update({minTime:null});time.setValue('10:30')
    const clearedBound=time.value
    time.destroy()
    const settings={minuteStep:15}
    const field=createDatePickerInput(host,{view:'time',value:'09:30',options:settings})
    settings.minuteStep=1
    field.input.value='09:31'
    field.input.dispatchEvent(new Event('input',{bubbles:true}))
    field.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
    const input={value:field.value,text:field.input.value,valid:field.input.validity.valid}
    field.destroy();host.remove()
    return {mutation,afterNested,afterLater,clearedBound,input}
  })
  assert.deepEqual(result,{mutation:'10:00',afterNested:'12:00',afterLater:'12:00',clearedBound:'10:30',input:{value:'09:30',text:'09:31',valid:false}})
 }finally{await page.close()}
})

test('time construction uses the first value supplied by an option accessor', async () => {
  const result = await page.evaluate(async () => {
    const { TimePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    let reads = 0
    const time = new TimePicker(host, {
      inline: true,
      get value() { return ++reads === 1 ? '09:30' : '12:00' },
    })
    try { return { value: time.value, reads } } finally { time.destroy(); host.remove() }
  })
  assert.deepEqual(result, { value: '09:30', reads: 1 })
})

test('Gregorian calendar day names include the era for year zero and earlier', async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, timezoneId: 'Asia/Tokyo' })
  try {
    await page.goto(url)
    await page.evaluate(async () => {
      const { CalendarDatePicker, civilDayNumber, localDate } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.id = 'calendar-era-test'
      host.style.width = '340px'
      document.body.prepend(host)
      const changes = []
      const picker = new CalendarDatePicker(host, {
        inline: true, locale: 'en-US', value: localDate(-42, 5, 15, 12),
        minDate: localDate(-43, 0, 1), maxDate: localDate(2026, 11, 31),
        onChange(value, reason) { changes.push([value.getFullYear(), value.getMonth() + 1, value.getDate(), reason]) },
      })
      window.calendarEra = { host, picker, changes, localDate, civilDayNumber }
    })
    const host = page.locator('#calendar-era-test')
    for (const locale of ['en-US', 'de-DE', 'ja-JP', 'ar-EG', 'th-TH', 'fa-IR']) {
      await page.evaluate(locale => window.calendarEra.picker.update({ locale }), locale)
      for (const year of [-42, 0, 1, 2026]) {
        const { ordinal, name } = await page.evaluate(({ locale, year }) => {
          const { picker, localDate, civilDayNumber } = window.calendarEra
          picker.setValue(localDate(year, 5, 15, 12))
          const date = new Date(0)
          date.setUTCFullYear(year, 5, 16)
          const common = { calendar: 'gregory', timeZone: 'UTC' }
          const format = year <= 0
            ? { ...common, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', era: 'short' }
            : { ...common, dateStyle: 'full' }
          return { ordinal: civilDayNumber(year, 6, 16), name: new Intl.DateTimeFormat(locale, format).format(date) }
        }, { locale, year })
        const day = host.locator(`button[data-day-ordinal="${ordinal}"]`)
        await expect(day, `${locale}, year ${year}`).toHaveAccessibleName(name)
        await day.focus()
        await page.keyboard.press('Enter')
        assert.deepEqual(await page.evaluate(() => {
          const { picker, changes } = window.calendarEra
          const selected = picker.value
          return { date: [selected.getFullYear(), selected.getMonth()+1, selected.getDate()], changes: changes.splice(0) }
        }), { date: [year, 6, 16], changes: [[year, 6, 16, 'select']] })
      }
    }
  } finally {
    await page.evaluate(() => { window.calendarEra?.picker.destroy(); window.calendarEra?.host.remove() })
    await page.close()
  }
})

test('widget factory uses the view selected at construction for a structural time configuration', async () => {
  const result = await page.evaluate(async () => {
    const { createDatePickerWidget } = await import('./dist/index.js')
    const host = document.createElement('div')
    document.body.append(host)
    try {
      // A lazy settings provider supplies the next requested view on access.
      const views = ['time', 'wheel']
      const options = Object.assign(Object.create({ get view() { return views.shift() } }), { value: '09:30' })
      const picker = createDatePickerWidget(host, options)
      try {
        picker.setValue('10:45')
        return [picker.value, views]
      } finally { picker.destroy() }
    } finally { host.remove() }
  })
  assert.deepEqual(result, ['10:45', ['wheel']])
})
