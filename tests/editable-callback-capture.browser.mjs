import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

test('editable callback getter is captured once before validation and reused for committed changes', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 950, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const host = document.createElement('form')
      host.id = 'editable-callback'
      host.style.cssText = 'position:fixed;top:15px;left:15px;width:340px;z-index:100'
      document.body.append(host)
      window.calls = []
      window.reads = 0
      const config = { view: 'calendar', name: 'date', format: 'iso', value: new Date(2026, 0, 9) }
      Object.defineProperty(config, 'onChange', {
        configurable: true,
        get() {
          reads++
          delete this.onChange
          return (value, reason) => calls.push([value.toISOString().slice(0, 10), reason])
        },
      })
      window.field = createDatePickerInput(host, config)
    })
    await page.locator('#editable-callback input').fill('2026-01-10')
    await page.locator('#editable-callback input').press('Enter')
    assert.deepEqual(await page.evaluate(() => ({
      value: field.value.toISOString().slice(0, 10), text: field.input.value, calls, reads,
    })), { value: '2026-01-10', text: '2026-01-10', calls: [['2026-01-10', 'input']], reads: 1 })
    await page.evaluate(() => field.destroy())
  } finally { await browser.close() }
})

test('all editable views validate the same callback they invoke for native commits and panel actions', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 950, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      window.mountCallback = (view, kind, periodView) => {
        const form = document.createElement('form')
        form.id = 'editable-callback-matrix'
        form.style.cssText = 'position:fixed;top:15px;left:15px;width:340px;z-index:100'
        document.body.append(form)
        const state = { reads: 0, getterReceiver: true, calls: [], submitted: [], inputEvents: [], firstReceiver: undefined }
        const text = value => value === null ? null : typeof value === 'string' ? value : value.toISOString().slice(0, 10)
        const first = function (value, reason) {
          state.firstReceiver ??= this
          state.calls.push(['first', text(value), reason, this === state.firstReceiver, this !== config])
        }
        const later = function (value, reason) { state.calls.push(['later', text(value), reason]) }
        class InheritedCallback {
          get onChange() {
            state.getterReceiver &&= this === config
            return ++state.reads === 1 ? first : later
          }
        }
        const config = Object.assign(kind === 'inherited' ? new InheritedCallback() : {}, {
          view, name: 'date', format: 'iso',
          value: view === 'time' ? '09:30' : view === 'period' ? '2026-01' : new Date(2026, 0, 9),
          options: { clearable: true, clearLabel: 'Clear test selection', ...(periodView ? { view: periodView } : {}) },
        })
        if (kind === 'plain') config.onChange = first
        else if (kind === 'one-shot') Object.defineProperty(config, 'onChange', {
          configurable: true,
          get() {
            state.getterReceiver &&= this === config
            state.reads++
            delete this.onChange
            return first
          },
        })
        const field = createDatePickerInput(form, config)
        field.input.addEventListener('input', event => state.inputEvents.push(event.isTrusted))
        form.addEventListener('submit', event => {
          if (!event.defaultPrevented) state.submitted.push([text(field.value), new FormData(form).get('date')])
          event.preventDefault()
        })
        window.callbackField = field
        window.submitCallbackForm = () => form.requestSubmit()
        window.readCallback = () => ({
          reads: state.reads, getterReceiver: state.getterReceiver, calls: state.calls, submitted: state.submitted,
          inputEvents: state.inputEvents, value: text(field.value), text: field.input.value, valid: field.input.validity.valid,
        })
        window.destroyCallback = () => { field.destroy(); form.remove() }
      }
    })
    for (const [view, periodView] of [['wheel'], ['calendar'], ['time'], ['period', 'calendar'], ['period', 'wheel']]) {
      const firstText = view === 'time' ? '10:15' : view === 'period' ? '2026-02' : '2026-01-10'
      const secondText = view === 'time' ? '11:30' : view === 'period' ? '2026-03' : '2026-01-11'
      for (const kind of ['plain', 'inherited', 'one-shot']) {
        await page.evaluate(({ view, kind, periodView }) => mountCallback(view, kind, periodView), { view, kind, periodView })
        const input = page.locator('#editable-callback-matrix input')
        await input.fill(firstText)
        await input.press('Enter')
        await input.fill(secondText)
        await page.evaluate(() => submitCallbackForm())
        const stateBeforeClear = await page.evaluate(() => readCallback())
        const calls = [
          ['first', firstText, 'input', true, true],
          ['first', secondText, 'input', true, true],
        ]
        const expected = {
          reads: kind === 'plain' ? 0 : 1, getterReceiver: true, calls,
          submitted: [[secondText, secondText]], inputEvents: [true, true],
          value: secondText, text: secondText, valid: true,
        }
        assert.deepEqual(stateBeforeClear, expected, `${view}/${periodView || ''}/${kind} typed and submitted`)
        await input.click()
        await page.locator('#editable-callback-matrix').getByRole('button', { name: 'Clear test selection', exact: true }).click()
        assert.deepEqual(await page.evaluate(() => readCallback()), {
          ...expected, value: null, text: '', calls: [...calls, ['first', null, 'clear', true, true]],
        }, `${view}/${periodView || ''}/${kind} panel action`)
        await page.evaluate(() => destroyCallback())
      }
    }
  } finally { await browser.close() }
})

test('editable callback capture preserves absent and null callbacks and rejects invalid ones before mounting', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      const accepted = [], invalid = []
      for (const view of ['wheel', 'calendar', 'time', 'period']) {
        for (const kind of ['absent', 'undefined', 'null']) {
          let reads = 0
          const config = { view, format: 'iso' }
          if (kind !== 'absent') Object.defineProperty(config, 'onChange', {
            get() { reads++; return kind === 'null' ? null : undefined },
          })
          const field = createDatePickerInput(host, config)
          field.value = view === 'time' ? '10:15' : view === 'period' ? '2026-02' : new Date(2026, 0, 10)
          accepted.push([view, kind, reads, field.input.value])
          field.destroy()
        }
        let reads = 0, options = 0
        try {
          createDatePickerInput(host, { view, get onChange() { reads++; return 42 }, get options() { options++; return {} } })
        } catch (error) { invalid.push([view, error.name, reads, options, host.childElementCount]) }
      }
      let unknownRead = 0
      try {
        createDatePickerInput(host, { view: 'unknown', get onChange() { unknownRead++; return 42 } })
      } catch (error) { invalid.push(['unknown', error.name, unknownRead, 0, host.childElementCount]) }
      host.remove()
      return { accepted, invalid }
    })
    const accepted = ['wheel', 'calendar', 'time', 'period'].flatMap(view => ['absent', 'undefined', 'null'].map(kind => [
      view, kind, kind === 'absent' ? 0 : 1, view === 'time' ? '10:15' : view === 'period' ? '2026-02' : '2026-01-10',
    ]))
    assert.deepEqual(result, { accepted, invalid: [
      ...['wheel', 'calendar', 'time', 'period'].map(view => [view, 'TypeError', 1, 0, 0]),
      ['unknown', 'RangeError', 0, 0, 0],
    ] })
  } finally { await browser.close() }
})
