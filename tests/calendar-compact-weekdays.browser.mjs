import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('narrow week-number calendars display distinguishable localized weekdays when possible', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.id = 'weekday-locales'
      host.style.cssText = 'position:fixed;left:8px;top:15px;width:calc(100vw - 16px);z-index:100'
      document.body.append(host)
      window.picker = new CalendarDatePicker(host, {
        inline: true, locale: 'en-US', showWeekNumbers: true, weekStartsOn: 0,
        value: new Date(2026, 0, 9),
      })
      window.readWeekdays = () => {
        const row = host.querySelector('.sdp-calendar__weekdays')
        const headers = [...row.querySelectorAll('[role=columnheader]')]
        return {
          full: headers.map(header => header.textContent),
          aria: headers.map(header => header.getAttribute('aria-label')),
          compact: headers.map(header => {
            const style = getComputedStyle(header, '::after')
            return style.content === 'none' || style.content === 'normal' ? null : JSON.parse(style.content)
          }),
          visibleSizes: headers.map(header => Number.parseFloat(getComputedStyle(header).fontSize)),
          fits: headers.every(header => header.clientWidth > 0 && header.clientHeight > 0 && header.scrollWidth <= header.clientWidth + 1
            && header.scrollHeight <= header.clientHeight + 1),
          rowFits: row.scrollWidth <= row.clientWidth + 1,
        }
      }
    })
    for (const width of [320,375]) {
      await page.setViewportSize({ width, height: 780 })
      for (const locale of ['en-US','ar-EG','pt-PT','pt-BR','hu-HU','id-ID','lv','sw','ur','hy','ha','jv','my','yo','sn','rw']) {
        const result = await page.evaluate(locale => {
          picker.update({ locale })
          const date = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2023, 0, index + 1)))
          const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
          const narrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' })
          return { ...readWeekdays(), expected: date.map(value => short.format(value)), narrow: date.map(value => narrow.format(value)) }
        }, locale)
        assert.deepEqual(result.full, result.expected, `${width} ${locale} full weekdays`)
        assert.deepEqual(result.aria, result.expected, `${width} ${locale} accessible weekdays`)
        assert.ok(result.visibleSizes.every(size => size === 0), `${width} ${locale} compacts should replace full text visually`)
        assert.ok(result.compact.every(Boolean), `${width} ${locale} compact labels visible`)
        if (new Set(result.expected).size === 7) {
          assert.equal(new Set(result.compact).size, 7, `${width} ${locale} ${JSON.stringify(result.compact)}`)
        }
        const originalTwo = result.expected.map(label => Array.from(label).slice(0, 2).join(''))
        const original = new Set(result.narrow).size > new Set(originalTwo).size ? result.narrow : originalTwo
        if (new Set(original).size === 7) assert.deepEqual(result.compact, original, `${width} ${locale} existing distinguishable labels`)
        else if (new Set(result.expected).size === 7) {
          const prefixes = await page.evaluate(({ locale, labels, compact }) => {
            if (typeof Intl.Segmenter !== 'function') return compact.every((value, index) => value === labels[index])
            const segmenter = new Intl.Segmenter(locale, { granularity: 'grapheme' })
            return compact.every((value, index) => {
              const pieces = Array.from(segmenter.segment(labels[index]), part => part.segment)
              const boundary = pieces.findIndex((_, length) => pieces.slice(0, length + 1).join('') === value)
              if (boundary < 0) return false
              const earlier = pieces.slice(0, Math.max(0, boundary)).map((_, length) => pieces.slice(0, length + 1).join('')).slice(1)
              return earlier.every(prefix => labels.some((label, other) => other !== index && label.startsWith(prefix)))
            })
          }, { locale, labels: result.expected, compact: result.compact })
          assert.ok(prefixes, `${width} ${locale} use the shortest distinguishing grapheme prefixes`)
        }
        assert.ok(result.fits && result.rowFits, `${width} ${locale} compact weekday text overflows a date column`)
      }
    }
    // The full weekday names and their accessible labels are not changed when
    // switching to wide viewports or when the week-number column is removed.
    await page.setViewportSize({ width: 750, height: 780 })
    await page.evaluate(() => picker.update({ locale: 'pt-BR' }))
    const wide = await page.evaluate(() => readWeekdays())
    assert.ok(wide.visibleSizes.every(size => size > 0) && wide.compact.every(label => label === null))
    assert.deepEqual(wide.full, wide.aria)
    await page.setViewportSize({ width: 375, height: 780 })
    await page.evaluate(() => picker.update({ showWeekNumbers: false }))
    const noWeeks = await page.evaluate(() => readWeekdays())
    assert.ok(noWeeks.visibleSizes.every(size => size > 0) && noWeeks.compact.every(label => label === null))
    assert.deepEqual(noWeeks.full, wide.full)
    assert.deepEqual(noWeeks.aria, wide.aria)
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})


test('long compact weekday names stay in their popup columns, also without optional Intl.Segmenter', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { CalendarDatePicker } = await import('./dist/index.js')
      const host = document.createElement('div')
      host.id = 'weekday-popup'
      host.style.cssText = 'position:fixed;left:8px;top:15px;width:calc(100vw - 16px);z-index:100'
      document.body.append(host)
      window.picker = new CalendarDatePicker(host, {
        locale: 'en-US', showWeekNumbers: true, weekStartsOn: 0,
        value: new Date(2026, 0, 9),
      })
      picker.open()
    })
    for (const width of [320,375]) {
      await page.setViewportSize({ width, height: 780 })
      for (const locale of ['pt-BR','hu-HU','id-ID','lv','sw','ur']) {
        const result = await page.evaluate(async locale => {
          picker.update({ locale })
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          const panel = document.querySelector('#weekday-popup .sdp-datepicker__popover')
          const row = panel.querySelector('.sdp-calendar__weekdays')
          const headers = [...row.querySelectorAll('[role=columnheader]')]
          const rect = panel.getBoundingClientRect()
          return {
            compact: headers.map(header => JSON.parse(getComputedStyle(header,'::after').content)),
            full: headers.map(header => header.textContent),
            fits: headers.every(header => header.clientWidth > 0 && header.clientHeight > 0 && header.scrollWidth <= header.clientWidth + 1 && header.scrollHeight <= header.clientHeight + 1),
            rowFits: row.scrollWidth <= row.clientWidth + 1,
            popupFits: rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= innerWidth + 1,
          }
        }, locale)
        if (new Set(result.full).size === 7) assert.equal(new Set(result.compact).size, 7, `${width} ${locale}`)
        assert.ok(result.fits && result.rowFits && result.popupFits, `${width} ${locale} ${JSON.stringify(result)}`)
      }
    }
    const fallback = await page.evaluate(() => {
      const original = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')
      Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined })
      try {
        picker.update({ locale: 'pt-PT' })
        const row = document.querySelector('#weekday-popup .sdp-calendar__weekdays')
        const headers = [...row.querySelectorAll('[role=columnheader]')]
        return {
          full: headers.map(header => header.textContent),
          narrow: Array.from({ length: 7 }, (_, index) => new Intl.DateTimeFormat('pt-PT', { weekday: 'narrow', timeZone: 'UTC' }).format(new Date(Date.UTC(2023, 0, index + 1)))),
          compact: headers.map(header => JSON.parse(getComputedStyle(header,'::after').content)),
          fits: headers.every(header => header.clientWidth > 0 && header.clientHeight > 0 && header.scrollWidth <= header.clientWidth + 1 && header.scrollHeight <= header.clientHeight + 1),
        }
      } finally {
        if (original) Object.defineProperty(Intl, 'Segmenter', original)
        else delete Intl.Segmenter
      }
    })
    if (new Set(fallback.full.map(label => Array.from(label).slice(0, 2).join(''))).size < 7
      && new Set(fallback.narrow).size < 7 && new Set(fallback.full).size === 7) {
      assert.deepEqual(fallback.compact, fallback.full)
    }
    assert.ok(fallback.fits)
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})
