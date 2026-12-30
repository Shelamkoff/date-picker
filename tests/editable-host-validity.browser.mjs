import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'

const cases = [
  { view: 'wheel', initial: '2026-07-14', next: '2026-07-15', other: '2026-07-16' },
  { view: 'calendar', initial: '2026-07-14', next: '2026-07-15', other: '2026-07-16' },
  { view: 'time', initial: '09:30', next: '10:00', other: '10:30' },
  { view: 'period', initial: '2026-07', next: '2026-08', other: '2026-09' },
]

test('native application validity survives picker changes and takes priority over invalid drafts', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const config of cases) {
      await page.evaluate(async ({ view, initial }) => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const form = document.createElement('form')
        document.body.replaceChildren(form)
        const convert = text => view === 'wheel' || view === 'calendar' ? new Date(text + 'T00:00:00') : text
        const changes = []
        const field = createDatePickerInput(form, {
          view, value: convert(initial), format: 'iso', name: 'pick', invalidMessage: 'Picker draft error',
          onChange: (_, reason) => changes.push(reason),
        })
        const submissions = []
        const button = document.createElement('button')
        button.type = 'submit'
        button.textContent = 'Submit'
        form.append(button)
        form.addEventListener('submit', event => {
          submissions.push({ prevented: event.defaultPrevented, text: new FormData(form).get('pick') })
          event.preventDefault()
        })
        window.fixture = { field, form, convert, changes, submissions, button }
        window.inspect = () => ({
          model: field.value instanceof Date ? field.value.toISOString().slice(0, 10) : field.value,
          text: field.input.value, message: field.input.validationMessage,
          custom: field.input.validity.customError, valid: field.input.validity.valid,
          changes: [...changes], submissions: [...submissions],
        })
      }, config)
      const input = page.locator('input[name=pick]')
      const inspect = () => page.evaluate(() => window.inspect())
      const expectError = async (message, model, text) => {
        const state = await inspect()
        assert.deepEqual({ message: state.message, model: state.model, text: state.text, custom: state.custom, valid: state.valid },
          { message, model, text, custom: Boolean(message), valid: !message }, config.view)
      }
      await page.evaluate(next => {
        const { field, form, convert } = fixture
        field.input.setCustomValidity('Application error')
        field.value = convert(next)
        form.requestSubmit()
      }, config.next)
      await expectError('Application error', config.next, config.next)
      assert.deepEqual((await inspect()).submissions, [], config.view + ' programmatic assignment must not allow submission')
      await input.fill('not available')
      await input.press('Enter')
      await expectError('Application error', config.next, 'not available')
      await page.evaluate(() => { fixture.field.input.setCustomValidity(''); fixture.form.requestSubmit() })
      await expectError('Picker draft error', config.next, 'not available')
      assert.deepEqual((await inspect()).submissions, [], config.view + ' invalid draft revealed after application clears')
      await page.evaluate(() => fixture.field.input.setCustomValidity('Application replacement'))
      await input.fill(config.other)
      await input.press('Enter')
      await expectError('Application replacement', config.other, config.other)
      await page.evaluate(() => { fixture.form.requestSubmit(); fixture.form.reset(); fixture.field.flushFormReset() })
      await expectError('Application replacement', config.initial, config.initial)
      assert.deepEqual((await inspect()).submissions, [], config.view + ' application error survives native reset')
      await page.evaluate(() => { fixture.form.noValidate = true; fixture.form.requestSubmit() })
      assert.deepEqual((await inspect()).submissions, [{ prevented: false, text: config.initial }], config.view + ' native noValidate')
      await input.fill('not available')
      await page.evaluate(() => fixture.form.requestSubmit())
      assert.deepEqual((await inspect()).submissions,
        [{ prevented: false, text: config.initial }, { prevented: true, text: 'not available' }], config.view + ' invalid picker draft still rejected')
      await page.evaluate(() => {
        const { field, form } = fixture
        form.noValidate = false
        field.input.setCustomValidity('')
        form.reset()
        field.flushFormReset()
      })
      await expectError('', config.initial, config.initial)
      await page.evaluate(() => {
        const { field, form } = fixture
        form.requestSubmit()
        field.input.setCustomValidity('Retained application error')
        field.input.disabled = true
        field.value = field.value
        field.input.disabled = false
      })
      await expectError('Retained application error', config.initial, config.initial)
      const teardown = await page.evaluate(() => {
        const { field } = fixture
        field.destroy()
        const retained = field.input.validationMessage
        const ownsSetter = Object.hasOwn(field.input, 'setCustomValidity')
        field.input.setCustomValidity('')
        return { retained, ownsSetter, cleared: field.input.validity.valid }
      })
      assert.deepEqual(teardown, { retained: 'Retained application error', ownsSetter: false, cleared: true }, config.view)
    }
  } finally { await browser.close() }
})

test('draft and application errors remain independent during canceled resets, native method calls and teardown', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.replaceChildren(form)
      const field = createDatePickerInput(form, { view: 'time', value: '09:30', name: 'pick', invalidMessage: 'Same error' })
      const button = document.createElement('button')
      button.type = 'submit'
      button.formNoValidate = true
      form.append(button)
      const submits = []
      form.addEventListener('submit', event => { submits.push(event.defaultPrevented); event.preventDefault() })
      window.fixture = { field, form, button, submits }
    })
    const input = page.locator('input[name=pick]')
    await input.fill('not available')
    await input.press('Enter')
    const result = await page.evaluate(() => {
      const { field, form, button, submits } = fixture
      const input = field.input
      const messages = [input.validationMessage]
      input.setCustomValidity('Same error')
      form.addEventListener('reset', event => event.preventDefault(), { once: true })
      form.reset()
      field.flushFormReset()
      messages.push(input.validationMessage)
      input.setCustomValidity('')
      messages.push(input.validationMessage)
      field.value = '10:00'
      messages.push(input.validationMessage)
      input.disabled = true
      input.setCustomValidity('Disabled custom error')
      const disabled = { custom: input.validity.customError, message: input.validationMessage }
      input.disabled = false
      messages.push(input.validationMessage)
      form.requestSubmit(button)
      input.readOnly = true
      form.requestSubmit()
      input.readOnly = false
      messages.push(input.validationMessage)
      input.setCustomValidity('')
      const other = document.createElement('input')
      input.setCustomValidity.call(other, 'Other control')
      const errors = []
      try { input.setCustomValidity() } catch (error) { errors.push(error.name) }
      try { input.setCustomValidity(Symbol('invalid')) } catch (error) { errors.push(error.name) }
      input.setCustomValidity(undefined)
      messages.push(input.validationMessage)
      input.setCustomValidity('')
      const native = { other: other.validationMessage, errors }
      return { messages, disabled, native, submits }
    })
    assert.deepEqual(result, {
      messages: ['Same error', 'Same error', 'Same error', '', 'Disabled custom error', 'Disabled custom error', 'undefined'],
      disabled: { custom: true, message: '' },
      native: { other: 'Other control', errors: ['TypeError', 'TypeError'] },
      submits: [false, false],
    })
    await input.fill('not available')
    await input.press('Enter')
    const destroyed = await page.evaluate(() => {
      const { field } = fixture
      const input = field.input
      const before = input.validationMessage
      field.destroy()
      return { before, after: input.validationMessage, custom: input.validity.customError, ownMethod: Object.hasOwn(input, 'setCustomValidity'), ariaInvalid: input.getAttribute('aria-invalid') }
    })
    assert.deepEqual(destroyed, { before: 'Same error', after: '', custom: false, ownMethod: false, ariaInvalid: null })
  } finally { await browser.close() }
})

test('native validity coercion can destroy the binding without restoring a retired picker error', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const { view, initial } of cases) {
      for (const scenario of ['clear', 'clearWithoutApplicationError', 'replace', 'throw']) {
        await page.evaluate(async ({ view, initial }) => {
          const { createDatePickerInput } = await import('./dist/index.js')
          const host = document.createElement('div')
          document.body.replaceChildren(host)
          const value = view === 'wheel' || view === 'calendar' ? new Date(initial + 'T00:00:00') : initial
          window.field = createDatePickerInput(host, { view, value, format: 'iso', invalidMessage: 'Picker draft error' })
        }, { view, initial })
        const input = page.locator('.sdp-date-input__field')
        await input.fill('not available')
        await input.press('Enter')
        const observed = await page.evaluate(scenario => {
          const retained = field.input
          const draft = retained.validationMessage
          if (scenario !== 'clearWithoutApplicationError') retained.setCustomValidity('Application error')
          const before = retained.validationMessage
          let coercions = 0
          let threw = false
          const failure = new Error('Host coercion failure')
          try {
            retained.setCustomValidity({
              toString() {
                coercions++
                field.destroy()
                if (scenario === 'throw') throw failure
                if (scenario === 'clear') retained.setCustomValidity('Nested native error')
                return scenario === 'replace' ? 'Replacement application error' : ''
              },
            })
          } catch (error) {
            if (error !== failure) throw error
            threw = true
          }
          const result = {
            draft, before, coercions, threw,
            after: retained.validationMessage, custom: retained.validity.customError, valid: retained.validity.valid,
            ownMethod: Object.hasOwn(retained, 'setCustomValidity'),
            nativeMethod: retained.setCustomValidity === HTMLInputElement.prototype.setCustomValidity,
            connected: retained.isConnected, ariaInvalid: retained.getAttribute('aria-invalid'),
          }
          retained.setCustomValidity('')
          return { ...result, nativeClear: retained.validationMessage }
        }, scenario)
        const after = scenario === 'replace' ? 'Replacement application error' : scenario === 'throw' ? 'Application error' : ''
        assert.deepEqual(observed, {
          draft: 'Picker draft error', before: scenario === 'clearWithoutApplicationError' ? 'Picker draft error' : 'Application error',
          coercions: 1, threw: scenario === 'throw', after, custom: Boolean(after), valid: !after,
          ownMethod: false, nativeMethod: true, connected: false, ariaInvalid: null, nativeClear: '',
        }, view + '/' + scenario)
      }
    }
  } finally { await browser.close() }
})

test('native value coercion cannot restore a retired picker validation error', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const { view, initial } of cases) {
      for (const scenario of ['replace', 'clear', 'new', 'preserve', 'throw', 'retainedSetter']) {
        await page.evaluate(async ({ view, initial }) => {
          const { createDatePickerInput } = await import('./dist/index.js')
          const host = document.createElement('div')
          document.body.replaceChildren(host)
          const changes = []
          const value = view === 'wheel' || view === 'calendar' ? new Date(initial + 'T00:00:00') : initial
          window.fixture = { field: createDatePickerInput(host, {
            view, value, format: 'iso', invalidMessage: 'Picker draft error',
            onChange: (_, reason) => changes.push(reason),
          }), changes }
        }, { view, initial })
        const input = page.locator('.sdp-date-input__field')
        await input.fill('not available')
        await input.press('Enter')
        const observed = await page.evaluate(scenario => {
          const { field, changes } = fixture
          const retained = field.input
          const draft = retained.validationMessage
          const original = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
          const watched = Object.getOwnPropertyDescriptor(retained, 'value')
          if (scenario !== 'new') retained.setCustomValidity('Old application error')
          const before = retained.validationMessage
          let coercions = 0
          let threw = false
          const failure = new Error('Host coercion failure')
          const retire = () => {
            field.destroy()
            if (scenario !== 'preserve') retained.setCustomValidity(scenario === 'clear' ? '' : 'New native error')
          }
          try {
            const text = {
              toString() {
                coercions++
                if (scenario !== 'retainedSetter') retire()
                if (scenario === 'throw') throw failure
                return 'Native text'
              },
            }
            if (scenario === 'retainedSetter') {
              retire()
              watched.set.call(retained, text)
            } else retained.value = text
          } catch (error) {
            if (error !== failure) throw error
            threw = true
          }
          return { draft, before, watched: watched.set !== original.set, coercions, threw,
            value: retained.value, message: retained.validationMessage, valid: retained.validity.valid,
            custom: retained.validity.customError, ariaInvalid: retained.getAttribute('aria-invalid'),
            ownsValue: Object.hasOwn(retained, 'value'), ownsValidity: Object.hasOwn(retained, 'setCustomValidity'),
            disconnected: !retained.isConnected, changes }
        }, scenario)
        const message = scenario === 'clear' ? '' : scenario === 'preserve' ? 'Old application error' : 'New native error'
        assert.deepEqual(observed, {
          draft: 'Picker draft error', before: scenario === 'new' ? 'Picker draft error' : 'Old application error',
          watched: true, coercions: 1, threw: scenario === 'throw',
          value: scenario === 'throw' ? 'not available' : 'Native text', message,
          valid: !message, custom: Boolean(message), ariaInvalid: null,
          ownsValue: false, ownsValidity: false, disconnected: true, changes: [],
        }, view + ' ' + scenario)
      }
    }
  } finally { await browser.close() }
})

test('an active invalid value watcher still reconciles native writes after host callbacks and resets', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const { view, initial, next, other } of cases) {
      for (const scenario of ['validity', 'value', 'reset']) {
        await page.evaluate(async ({ view, initial }) => {
          const { createDatePickerInput } = await import('./dist/index.js')
          const form = document.createElement('form')
          document.body.replaceChildren(form)
          const convert = text => view === 'wheel' || view === 'calendar' ? new Date(text + 'T00:00:00') : text
          const changes = []
          const field = createDatePickerInput(form, {
            view, value: convert(initial), format: 'iso', name: 'pick', invalidMessage: 'Picker draft error',
            onChange: (_, reason) => changes.push(reason),
          })
          const submissions = []
          form.addEventListener('submit', event => {
            submissions.push({ prevented: event.defaultPrevented, text: new FormData(form).get('pick') })
            event.preventDefault()
          })
          window.fixture = { field, form, convert, changes, submissions }
        }, { view, initial })
        const input = page.locator('input[name=pick]')
        await input.fill('not available')
        await input.press('Enter')
        const observed = await page.evaluate(({ scenario, next, other }) => {
          const { field, form, convert, changes, submissions } = fixture
          const retained = field.input
          const draft = retained.validationMessage
          let coercions = 0
          retained.value = {
            toString() {
              coercions++
              if (scenario === 'validity') retained.setCustomValidity('New application error')
              if (scenario === 'value') field.value = convert(other)
              if (scenario === 'reset') { form.reset(); field.flushFormReset() }
              return next
            },
          }
          const afterWrite = { text: retained.value, message: retained.validationMessage }
          retained.setCustomValidity('')
          form.requestSubmit()
          const value = field.value instanceof Date ? field.value.toISOString().slice(0, 10) : field.value
          field.destroy()
          return { draft, coercions, afterWrite, value, changes, submissions }
        }, { scenario, next, other })
        assert.deepEqual(observed, {
          draft: 'Picker draft error', coercions: 1,
          afterWrite: { text: next, message: scenario === 'validity' ? 'New application error' : '' },
          value: next, changes: ['input'], submissions: [{ prevented: false, text: next }],
        }, view + ' ' + scenario)
      }
    }
  } finally { await browser.close() }
})
