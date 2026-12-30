import assert from 'node:assert/strict'
import { test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'

test('independent package instances associate every editable combobox with its own panel', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage()
    const fixture = new URL('./editable-panel-id.html', url).href
    await page.route(fixture, route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><body><main></main><iframe></iframe>',
    }))
    await page.goto(fixture)
    const entry = new URL('./dist/index.js', url).href
    const [main, second] = page.frames()
    const associations = []
    // Two independently loaded copies create fields in the same owner document.
    for (const frame of [main, second, main]) {
      associations.push(await frame.evaluate(async entry => {
        const { createDatePickerInput } = await import(entry)
        const doc = window.parent.document
        const field = createDatePickerInput(doc.querySelector('main'), { view: 'time', value: '12:30' })
        const id = field.input.getAttribute('aria-controls')
        return doc.getElementById(id) === field.element.querySelector('[role="dialog"]')
      }, entry))
    }
    assert.deepEqual(associations, [true, true, true])
  } finally { await browser.close() }
})
