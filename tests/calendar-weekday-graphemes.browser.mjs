import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

async function mountGraphemeFixture(page, inline) {
  await page.evaluate(async inline => {
    const { CalendarDatePicker } = await import('./dist/index.js')
    const host = document.createElement('div')
    host.id = 'weekday-graphemes'
    host.style.cssText = 'position:fixed;left:8px;top:15px;width:calc(100vw - 16px);z-index:100'
    document.body.append(host)
    window.picker = new CalendarDatePicker(host, {
      inline, locale: 'en-US', showWeekNumbers: true, weekStartsOn: 0,
      value: new Date(2026, 0, 9),
    })
    if (!inline) picker.open()
    window.readGraphemes = locale => {
      const headers = [...host.querySelectorAll('[role=columnheader]')]
      const values = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2023, 0, index + 1)))
      const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
      const narrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' })
      const full = values.map(value => short.format(value))
      const narrows = values.map(value => narrow.format(value))
      const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(locale, { granularity: 'grapheme' }) : null
      const safe = full.map((label, index) => {
        const prefixes = segmenter ? [...segmenter.segment(label)].map(({ index, segment }) => label.slice(0, index + segment.length)) : [label]
        return [...prefixes, narrows[index]]
      })
      const panel = host.querySelector('.sdp-datepicker__popover')?.getBoundingClientRect()
      return {
        full, narrows, safe, hasSegmenter: Boolean(segmenter),
        panelFits: inline || Boolean(panel && panel.width > 0 && panel.height > 0 && panel.left >= -1 && panel.right <= innerWidth + 1), aria: headers.map(header => header.getAttribute('aria-label')),
        compact: headers.map(header => {
          const content = getComputedStyle(header, '::after').content
          return content === 'none' || content === 'normal' ? null : JSON.parse(content)
        }),
        fits: headers.every(header => header.clientWidth > 0 && header.clientHeight > 0
          && header.scrollWidth <= header.clientWidth + 1 && header.scrollHeight <= header.clientHeight + 1),
        text: headers.map(header => header.textContent),
      }
    }
  }, inline)
}

test('compact weekday labels retain complete localized graphemes even when short names are distinct', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await mountGraphemeFixture(page, true)
    for (const width of [320,375]) {
      await page.setViewportSize({ width, height: 780 })
      for (const locale of ['hi-IN','bn-BD','bn-IN','mr-IN','gu-IN','ta-IN','te-IN','kn-IN','ml-IN','th-TH','pt-PT','en-US','ar-EG']) {
        const result = await page.evaluate(locale => { picker.update({ locale }); return readGraphemes(locale) }, locale)
        assert.deepEqual(result.text, result.full, `${width} ${locale} full labels`)
        assert.deepEqual(result.aria, result.full, `${width} ${locale} accessibility labels`)
        if (new Set(result.full).size === 7) assert.equal(new Set(result.compact).size, 7, `${width} ${locale} unique labels`)
        assert.ok(result.compact.every((label, index) => result.safe[index].includes(label)),
          `${width} ${locale} split grapheme: ${JSON.stringify({ full: result.full, visible: result.compact, safe: result.safe })}`)
        const previousTwo = result.full.map(label => Array.from(label).slice(0, 2).join(''))
        const previous = new Set(result.narrows).size > new Set(previousTwo).size ? result.narrows : previousTwo
        if (result.hasSegmenter && new Set(previous).size === 7) {
          for (let index = 0; index < previous.length; index += 1) {
            if (result.safe[index].includes(previous[index])) assert.equal(result.compact[index], previous[index],
              `${width} ${locale} preserve already safe compact label`)
          }
        }
        assert.ok(result.fits, `${width} ${locale} labels must fit their date columns`)
      }
    }
    await page.setViewportSize({ width: 750, height: 780 })
    await page.evaluate(() => picker.update({ locale: 'bn-IN' }))
    const wide = await page.evaluate(() => readGraphemes('bn-IN'))
    assert.ok(wide.compact.every(label => label === null))
    assert.deepEqual(wide.text, wide.full)
    assert.deepEqual(wide.aria, wide.full)
    await page.setViewportSize({ width: 375, height: 780 })
    await page.evaluate(() => picker.update({ showWeekNumbers: false }))
    const noWeeks = await page.evaluate(() => readGraphemes('bn-IN'))
    assert.ok(noWeeks.compact.every(label => label === null))
    assert.deepEqual(noWeeks.text, wide.full)
    assert.deepEqual(noWeeks.aria, wide.full)
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})


test('popup weekday labels remain complete and fit with or without optional grapheme segmentation', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await mountGraphemeFixture(page, false)
    for (const hasSegmenter of [true, false]) {
      if (!hasSegmenter) await page.evaluate(() => {
        Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined })
      })
      for (const width of [320,375]) {
        await page.setViewportSize({ width, height: 780 })
        for (const locale of ['hi-IN','bn-BD','ml-IN','pt-PT','en-US','ar-EG']) {
          const result = await page.evaluate(async locale => {
            picker.update({ locale })
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            return readGraphemes(locale)
          }, locale)
          if (new Set(result.full).size === 7) assert.equal(new Set(result.compact).size, 7)
          assert.deepEqual(result.aria, result.full)
          assert.ok(result.compact.every((label, index) => result.safe[index].includes(label)),
            `${width} ${locale} optional segmenter=${hasSegmenter}`)
          assert.ok(result.fits && result.panelFits, `${width} ${locale} popup geometry; optional segmenter=${hasSegmenter}`)
          if (!hasSegmenter) assert.ok(result.compact.every((label, index) => label === result.full[index] || label === result.narrows[index]))
        }
      }
    }
    await page.evaluate(() => picker.destroy())
  } finally { await browser.close() }
})
