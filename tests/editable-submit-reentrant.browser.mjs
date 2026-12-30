import test from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'
import { inspectHeap } from './heap-retention.mjs'

test('native submit revalidates callback-created raw drafts in the same request, preserving submitter and duplicate names', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    const requests = []
    await page.route('**/submit-reentrant-receipt', async route => {
      requests.push([...new URLSearchParams(route.request().postData() ?? '')])
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Received</title>' })
    })
    await page.goto(url)
    for (const order of ['same', 'ab', 'ba']) for (const silent of [false, true]) for (const accepted of [true, false]) {
      await t.test(`${order}/${silent ? 'silent' : 'input'}/${accepted ? 'valid' : 'invalid'}`, async () => {
        requests.length = 0
        await page.evaluate(async ({ order, silent, accepted }) => {
          const { createDatePickerInput } = await import('./dist/index.js')
          document.body.replaceChildren()
          const target = document.createElement('iframe')
          target.name = 'receipt'
          target.hidden = true
          const form = document.createElement('form')
          form.method = 'post'
          form.action = new URL('submit-reentrant-receipt', location.href).href
          form.target = target.name
          document.body.append(target, form)
          const plain = document.createElement('input')
          plain.type = 'hidden'; plain.name = 'pick'; plain.value = 'unrelated'
          form.append(plain)
          const edits = []
          const fields = {}
          const changes = []
          const edit = (name, value, emit = true) => {
            const field = fields[name]
            field.input.value = value
            if (emit) field.input.dispatchEvent(new Event('input', { bubbles: true }))
          }
          const later = order === 'same' ? 'a' : order[1]
          const earlier = order === 'same' ? 'a' : order[0]
          const firstValue = { a: '10:00', b: '11:30' }
          const finalValue = { a: '10:30', b: '12:00' }
          for (const name of order === 'same' ? ['a'] : Array.from(order)) {
            fields[name] = createDatePickerInput(form, {
              view: 'time', name: 'pick', value: name === 'a' ? '09:30' : '11:00', invalidMessage: 'Picker draft error',
              onChange: (value, reason) => {
                changes.push([name, value, reason])
                if (name === later && value === firstValue[name] && !edits.length) {
                  edits.push(earlier)
                  edit(earlier, accepted ? finalValue[earlier] : 'not available', !silent)
                }
              },
            })
          }
          const save = document.createElement('button')
          save.type = 'submit'; save.name = 'action'; save.value = 'save'
          save.textContent = 'Save'
          const other = document.createElement('button')
          other.type = 'submit'; other.name = 'action'; other.value = 'other'
          other.textContent = 'Other'
          form.append(save, other)
          const submits = [], payloads = []
          form.addEventListener('submit', event => submits.push({ prevented: event.defaultPrevented, original: event.submitter === save }))
          form.addEventListener('formdata', event => payloads.push([...event.formData]))
          for (const name of Object.keys(fields)) edit(name, firstValue[name])
          window.fixture = {
            form, save, fields, earlier, changes, submits, payloads, edit,
            snapshot: () => ({ changes: [...changes], submits: [...submits], payloads: [...payloads],
              fields: Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, {
                value: field.value, text: field.input.value, valid: field.input.validity.valid, message: field.input.validationMessage,
              }])),
            }),
          }
        }, { order, silent, accepted })
        const response = accepted ? page.waitForResponse('**/submit-reentrant-receipt') : null
        await page.evaluate(() => fixture.form.requestSubmit(fixture.save))
        if (response) await response
        const result = await page.evaluate(() => fixture.snapshot())
        const earlier = order === 'same' ? 'a' : order[0]
        const firstValue = { a: '10:00', b: '11:30' }
        const finalValue = { a: '10:30', b: '12:00' }
        const names = order === 'same' ? ['a'] : Array.from(order)
        const expectedChanges = names.map(name => [name, firstValue[name], 'input'])
        if (accepted) expectedChanges.push([earlier, finalValue[earlier], 'input'])
        assert.deepEqual(result.changes, expectedChanges)
        assert.deepEqual(result.submits, [{ prevented: !accepted, original: true }])
        const expectedPayload = [['pick', 'unrelated'], ...names.map(name => ['pick', name === earlier ? finalValue[name] : firstValue[name]]), ['action', 'save']]
        assert.deepEqual(result.payloads, accepted ? [expectedPayload] : [])
        assert.deepEqual(requests, accepted ? [expectedPayload] : [])
        for (const name of names) {
          const newValue = accepted && name === earlier ? finalValue[name] : firstValue[name]
          const invalid = !accepted && name === earlier
          assert.deepEqual(result.fields[name], { value: newValue, text: invalid ? 'not available' : newValue,
            valid: !invalid, message: invalid ? 'Picker draft error' : '' })
        }
        await page.evaluate(() => Object.values(fixture.fields).forEach(field => field.destroy()))
      })
    }
  } finally { await browser.close() }
})

test('finite callback edits converge in one submit for all four editable views and across fields', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    const cases = [
      { view: 'wheel', initial: '2026-07-14', values: ['2026-07-15', '2026-07-16', '2026-07-17'] },
      { view: 'calendar', initial: '2026-07-14', values: ['2026-07-15', '2026-07-16', '2026-07-17'] },
      { view: 'time', initial: '09:30', values: ['10:00', '10:15', '10:30'] },
      { view: 'period', initial: '2026-07', values: ['2026-08', '2026-09', '2026-10'] },
    ]
    for (const { view, initial, values } of cases) {
      const result = await page.evaluate(async ({ view, initial, values }) => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const form = document.createElement('form')
        document.body.replaceChildren(form)
        const convert = text => view === 'wheel' || view === 'calendar' ? new Date(text + 'T00:00:00') : text
        const format = value => value instanceof Date ? value.toISOString().slice(0, 10) : value
        const changes = [], submissions = []
        const field = createDatePickerInput(form, { view, value: convert(initial), format: 'iso', name: 'pick',
          onChange: (value, reason) => {
            const text = format(value)
            changes.push([text, reason])
            const next = values[values.indexOf(text) + 1]
            if (next !== undefined) {
              field.input.value = next
              if (changes.length % 2 === 1) field.input.dispatchEvent(new Event('input', { bubbles: true }))
            }
          } })
        form.addEventListener('submit', event => {
          submissions.push({ prevented: event.defaultPrevented, text: new FormData(form).get('pick') })
          event.preventDefault()
        })
        field.input.value = values[0]
        form.requestSubmit()
        const result = { changes, submissions, value: format(field.value), text: field.input.value }
        field.destroy()
        return result
      }, { view, initial, values })
      assert.deepEqual(result, { changes: values.map(value => [value, 'input']),
        submissions: [{ prevented: false, text: values.at(-1) }], value: values.at(-1), text: values.at(-1) }, view)
    }
    await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.replaceChildren(form)
      const changes = [], submissions = []
      const button = document.createElement('button')
      button.type = 'submit'; button.textContent = 'Save chain'
      const edit = (field, text, emit) => {
        field.input.value = text
        if (emit) field.input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30', onChange: value => {
        changes.push(['a', value])
        if (value === '10:00') edit(b, '11:30', false)
        if (value === '10:30') edit(b, '12:00', true)
      } })
      const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: value => {
        changes.push(['b', value])
        if (value === '11:30') edit(a, '10:30', true)
      } })
      form.append(button)
      form.addEventListener('submit', event => {
        submissions.push({ prevented: event.defaultPrevented, fields: [...new FormData(form)] })
        event.preventDefault()
      })
      edit(a, '10:00', true)
      window.chain = { a, b, changes, submissions }
    })
    await page.getByRole('button', { name: 'Save chain' }).click()
    const chain = await page.evaluate(() => {
      const { a, b, changes, submissions } = window.chain
      const result = { changes, submissions, values: [a.value, b.value] }
      a.destroy(); b.destroy()
      return result
    })
    assert.deepEqual(chain, {
      changes: [['a', '10:00'], ['b', '11:30'], ['a', '10:30'], ['b', '12:00']],
      submissions: [{ prevented: false, fields: [['a', '10:30'], ['b', '12:00']] }],
      values: ['10:30', '12:00'],
    })
  } finally { await browser.close() }
})

test('submit reconciliation is bounded for cycles and nonconvergent valid edits, then a later request can recover', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const mode of ['toggle', 'monotonic', 'cross-field']) {
      const result = await page.evaluate(async mode => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const form = document.createElement('form')
        document.body.replaceChildren(form)
        const changes = [], submissions = []
        let running = true
        const edit = (field, value) => { field.input.value = value }
        const nextMinute = value => {
          const [hour, minute] = value.split(':').map(Number)
          const next = hour * 60 + minute + 1
          return String(Math.floor(next / 60)).padStart(2, '0') + ':' + String(next % 60).padStart(2, '0')
        }
        let b
        const a = createDatePickerInput(form, { view: 'time', name: 'a', value: mode === 'monotonic' ? '00:00' : '09:30',
          onChange: value => {
            changes.push(['a', value])
            if (!running) return
            if (mode === 'toggle') edit(a, value === '10:00' ? '10:30' : '10:00')
            else if (mode === 'monotonic') edit(a, nextMinute(value))
            else edit(b, value === '10:00' ? '11:30' : '12:00')
          } })
        if (mode === 'cross-field') b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00',
          onChange: value => {
            changes.push(['b', value])
            if (running) edit(a, value === '11:30' ? '10:30' : '10:00')
          } })
        form.addEventListener('submit', event => {
          submissions.push({ prevented: event.defaultPrevented, fields: event.defaultPrevented ? null : [...new FormData(form)] })
          event.preventDefault()
        })
        edit(a, mode === 'monotonic' ? '00:01' : '10:00')
        form.requestSubmit()
        const first = { count: changes.length, submit: submissions[0], a: a.value, draftA: a.input.value,
          b: b?.value, draftB: b?.input.value }
        running = false
        form.requestSubmit()
        const recovered = { count: changes.length, submit: submissions[1], a: a.value, draftA: a.input.value,
          b: b?.value, draftB: b?.input.value }
        a.destroy(); b?.destroy()
        return { first, recovered }
      }, mode)
      assert.equal(result.first.submit.prevented, true, mode)
      assert.equal(result.first.count, mode === 'cross-field' ? 66 : 65, mode + ' additional validations have deterministic limit')
      assert.equal(result.recovered.submit.prevented, false, mode + ' later request has a new budget')
      assert.equal(result.recovered.a, result.recovered.draftA)
      if (mode === 'cross-field') assert.equal(result.recovered.b, result.recovered.draftB)
      assert.ok(result.recovered.count > result.first.count)
    }
  } finally { await browser.close() }
})

test('revalidation preserves picker validation, native constraints and application error priority', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const nativeMode of ['normal', 'noValidate', 'formNoValidate']) for (const scenario of ['pattern', 'required', 'application', 'invalid']) {
      const result = await page.evaluate(async ({ nativeMode, scenario }) => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const form = document.createElement('form')
        document.body.replaceChildren(form)
        const button = document.createElement('button')
        button.type = 'submit'
        form.noValidate = nativeMode === 'noValidate'
        button.formNoValidate = nativeMode === 'formNoValidate'
        const changes = []
        const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30', invalidMessage: 'Picker draft error',
          onChange: (value, reason) => changes.push(['a', value, reason]) })
        const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: (value, reason) => {
          changes.push(['b', value, reason])
          if (scenario === 'pattern') { a.input.pattern = ' .*'; a.input.value = ' 10:30 ' }
          else if (scenario === 'required') { a.input.required = true; a.input.value = '   ' }
          else {
            a.input.setCustomValidity('Application error')
            a.input.value = scenario === 'invalid' ? 'not available' : '10:30'
          }
        } })
        form.append(button)
        const submits = []
        form.addEventListener('submit', event => {
          submits.push({ prevented: event.defaultPrevented, fields: event.defaultPrevented ? null : [...new FormData(form)] })
          event.preventDefault()
        })
        a.input.value = '10:00'
        b.input.value = '11:30'
        form.requestSubmit(button)
        const result = { changes, submits, value: a.value, text: a.input.value, valid: a.input.validity.valid,
          custom: a.input.validity.customError, valueMissing: a.input.validity.valueMissing,
          patternMismatch: a.input.validity.patternMismatch, message: a.input.validationMessage }
        a.input.setCustomValidity('')
        const revealed = a.input.validationMessage
        a.destroy(); b.destroy()
        return { ...result, revealed }
      }, { nativeMode, scenario })
      const label = nativeMode + '/' + scenario
      const invalid = scenario === 'invalid'
      const application = scenario === 'application' || invalid
      const value = invalid ? '10:00' : scenario === 'required' ? null : '10:30'
      const text = invalid ? 'not available' : value ?? ''
      const prevented = nativeMode === 'normal' || invalid
      assert.deepEqual(result.changes, [['a', '10:00', 'input'], ['b', '11:30', 'input'],
        ...(invalid ? [] : [['a', value, value === null ? 'clear' : 'input']])], label)
      assert.deepEqual(result.submits, [{ prevented, fields: prevented ? null : [['a', text], ['b', '11:30']] }], label)
      assert.deepEqual({ value: result.value, text: result.text, valid: result.valid, custom: result.custom,
        valueMissing: result.valueMissing, patternMismatch: result.patternMismatch },
        { value, text, valid: false, custom: application, valueMissing: scenario === 'required', patternMismatch: scenario === 'pattern' }, label)
      if (application) assert.equal(result.message, 'Application error', label)
      if (invalid) assert.equal(result.revealed, 'Picker draft error', label)
    }
  } finally { await browser.close() }
})

test('reconciliation follows form ownership and native disabled/read-only participation after callbacks', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const scenario of ['disabled', 'fieldset', 'legend', 'readOnly', 'destroy', 'move', 'externalValid', 'externalInvalid']) {
      const result = await page.evaluate(async scenario => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const form = document.createElement('form')
        form.id = 'submit-owner'
        const other = document.createElement('form')
        const external = document.createElement('div')
        document.body.replaceChildren(form, other, external)
        const fieldset = document.createElement('fieldset')
        const legend = document.createElement('legend')
        if (scenario === 'legend') fieldset.append(legend)
        form.append(fieldset)
        const aHost = document.createElement('div')
        const isExternal = scenario.startsWith('external')
        ;(isExternal ? external : scenario === 'legend' ? legend : fieldset).append(aHost)
        const changes = []
        const a = createDatePickerInput(aHost, { view: 'time', name: 'a', value: '09:30', form: isExternal ? form.id : undefined,
          invalidMessage: 'Picker draft error', onChange: value => changes.push(['a', value]) })
        const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: value => {
          changes.push(['b', value])
          a.input.value = scenario === 'externalValid' ? '10:30' : 'not available'
          a.input.dispatchEvent(new Event('input', { bubbles: true }))
          if (scenario === 'disabled') a.input.disabled = true
          if (scenario === 'fieldset' || scenario === 'legend') fieldset.disabled = true
          if (scenario === 'readOnly') a.input.readOnly = true
          if (scenario === 'destroy') a.destroy()
          if (scenario === 'move') other.append(aHost)
        } })
        const submissions = []
        for (const [which, owner] of [['original', form], ['other', other]]) owner.addEventListener('submit', event => {
          submissions.push({ which, prevented: event.defaultPrevented, fields: event.defaultPrevented ? null : [...new FormData(owner)] })
          event.preventDefault()
        })
        a.input.value = '10:00'
        b.input.value = '11:30'
        form.requestSubmit()
        if (scenario === 'move') other.requestSubmit()
        const result = { changes, submissions, value: a.value, text: a.input.value, message: a.input.validationMessage }
        a.destroy(); b.destroy()
        return result
      }, scenario)
      const rejected = scenario === 'legend' || scenario === 'externalInvalid'
      const readonly = scenario === 'readOnly'
      const external = scenario === 'externalValid'
      const expectedFields = rejected ? null : readonly ? [['a', 'not available'], ['b', '11:30']]
        : external ? [['b', '11:30'], ['a', '10:30']] : [['b', '11:30']]
      const expectedChanges = [['a', '10:00'], ['b', '11:30']]
      if (external) expectedChanges.push(['a', '10:30'])
      // Destroyed/moved/excluded fields no longer block the original form.
      assert.deepEqual(result.changes, expectedChanges, scenario)
      assert.deepEqual(result.submissions, [
        { which: 'original', prevented: rejected, fields: expectedFields },
        ...(scenario === 'move' ? [{ which: 'other', prevented: true, fields: null }] : []),
      ], scenario)
      if (rejected || scenario === 'move') assert.equal(result.message, 'Picker draft error', scenario)
    }
  } finally { await browser.close() }
})

test('completed native reset during a submit callback is reconciled before the request continues', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.replaceChildren(form)
      const changes = [], submits = []
      const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30',
        onChange: (value, reason) => changes.push(['a', value, reason]) })
      const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: (value, reason) => {
        changes.push(['b', value, reason])
        if (reason === 'input') form.reset()
      } })
      form.addEventListener('submit', event => {
        submits.push({ prevented: event.defaultPrevented, fields: [...new FormData(form)], a: a.value, b: b.value })
        event.preventDefault()
      })
      a.input.value = '10:00'; b.input.value = '11:30'
      form.requestSubmit()
      const result = { changes, submits, values: [a.value, b.value] }
      a.destroy(); b.destroy()
      return result
    })
    assert.deepEqual(result, {
      changes: [['a', '10:00', 'input'], ['b', '11:30', 'input'], ['a', '09:30', 'reset'], ['b', '11:00', 'reset']],
      submits: [{ prevented: false, fields: [['a', '09:30'], ['b', '11:00']], a: '09:30', b: '11:00' }],
      values: ['09:30', '11:00'],
    })
  } finally { await browser.close() }
})

test('native submit coordinates closed-shadow and owner-frame forms, including fallback without WeakRef', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const tree of ['closed', 'frame', 'fallback']) {
      const result = await page.evaluate(async tree => {
        const { createDatePickerInput } = await import('./dist/index.js')
        document.body.replaceChildren()
        const OriginalWeakRef = window.WeakRef
        if (tree === 'fallback') window.WeakRef = undefined
        let outer
        let owner = document
        let root = document.body
        if (tree === 'closed') {
          outer = document.createElement('div')
          document.body.append(outer)
          root = outer.attachShadow({ mode: 'closed' })
        } else if (tree === 'frame') {
          outer = document.createElement('iframe')
          const ready = new Promise(resolve => outer.addEventListener('load', resolve, { once: true }))
          outer.srcdoc = '<!doctype html><body></body>'
          document.body.append(outer)
          await ready
          owner = outer.contentDocument
          root = owner.body
        }
        const form = owner.createElement('form')
        root.append(form)
        const button = owner.createElement('button')
        button.type = 'submit'; button.textContent = 'Save'
        const changes = [], submits = []
        const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30',
          onChange: value => changes.push(['a', value]) })
        const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: value => {
          changes.push(['b', value])
          a.input.value = '10:30'
        } })
        form.append(button)
        // Retain the native event beyond this dispatch; transaction metadata
        // must not require WeakRef or keep a retired binding alive.
        const retainedEvents = []
        form.addEventListener('submit', event => {
          retainedEvents.push(event)
          submits.push({ prevented: event.defaultPrevented, fields: [...new owner.defaultView.FormData(form)] })
          event.preventDefault()
        })
        try {
          a.input.value = '10:00'
          b.input.value = '11:30'
          form.requestSubmit(button)
          a.input.value = '10:45'
          form.requestSubmit(button)
          // Fallback's short-lived transaction entries are released after
          // this native dispatch, even if the host retains the event object.
          await new Promise(resolve => setTimeout(resolve, 0))
          return { changes, submits, values: [a.value, b.value], retained: retainedEvents.length }
        } finally {
          a.destroy(); b.destroy(); outer?.remove()
          window.WeakRef = OriginalWeakRef
        }
      }, tree)
      assert.deepEqual(result, {
        changes: [['a', '10:00'], ['b', '11:30'], ['a', '10:30'], ['a', '10:45']],
        submits: [{ prevented: false, fields: [['a', '10:30'], ['b', '11:30']] },
          { prevented: false, fields: [['a', '10:45'], ['b', '11:30']] }],
        values: ['10:45', '11:30'], retained: 2,
      }, tree)
    }
  } finally { await browser.close() }
})

test('independent package realms reconcile earlier bindings in the same actual owner form', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    const fixture = new URL('./submit-reentrant-realms.html', url).href
    await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><form></form><iframe></iframe>' }))
    await page.goto(fixture)
    const entry = new URL('./dist/index.js', url).href
    const [main, second] = page.frames()
    await main.evaluate(async entry => {
      const { createDatePickerInput } = await import(entry)
      const form = document.querySelector('form')
      const changes = [], submits = []
      const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30', onChange: value => changes.push(['a', value]) })
      const button = document.createElement('button')
      button.type = 'submit'; button.textContent = 'Submit copies'
      form.append(button)
      form.addEventListener('submit', event => {
        submits.push({ prevented: event.defaultPrevented, fields: [...new FormData(form)] })
        event.preventDefault()
      })
      window.fixture = { form, a, changes, submits }
    }, entry)
    await second.evaluate(async entry => {
      const { createDatePickerInput } = await import(entry)
      const { form, a, changes } = parent.fixture
      const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: value => {
        changes.push(['b', value])
        a.input.value = '10:30'
        a.input.dispatchEvent(new Event('input', { bubbles: true }))
      } })
      parent.fixture.b = b
    }, entry)
    await main.evaluate(() => {
      fixture.a.input.value = '10:00'
      fixture.b.input.value = '11:30'
    })
    await page.getByRole('button', { name: 'Submit copies' }).click()
    const result = await main.evaluate(() => {
      const { a, b, changes, submits } = fixture
      const result = { changes, submits, values: [a.value, b.value] }
      a.destroy(); b.destroy()
      return result
    })
    assert.deepEqual(result, { changes: [['a', '10:00'], ['b', '11:30'], ['a', '10:30']],
      submits: [{ prevented: false, fields: [['a', '10:30'], ['b', '11:30']] }], values: ['10:30', '11:30'] })
  } finally { await browser.close() }
})

test('form ownership and native capture cancellation retain original binding order', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const rows = []
      for (const scenario of ['moveInValid', 'moveInInvalid', 'cancelBetween', 'newNormalized']) {
        const form = document.createElement('form')
        const other = document.createElement('form')
        const host = document.createElement('div')
        document.body.replaceChildren(form, other)
        other.append(host)
        const changes = [], submits = []
        let b, newer
        const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30', onChange: value => {
          changes.push(['a', value])
          if (scenario.startsWith('moveIn')) {
            form.append(host)
            b.input.value = scenario === 'moveInValid' ? '11:30' : 'not available'
          }
          if (scenario === 'newNormalized') {
            newer = createDatePickerInput(form, { view: 'time', name: 'new', value: '12:00' })
          }
        } })
        if (scenario === 'cancelBetween') document.addEventListener('submit', event => {
          if (event.target === form) event.preventDefault()
        }, { capture: true, once: true })
        if (scenario !== 'newNormalized') b = createDatePickerInput(scenario.startsWith('moveIn') ? host : form, {
          view: 'time', name: 'b', value: '11:00', onChange: value => changes.push(['b', value]),
        })
        form.addEventListener('submit', event => {
          submits.push({ prevented: event.defaultPrevented, fields: event.defaultPrevented ? null : [...new FormData(form)] })
          event.preventDefault()
        })
        a.input.value = '10:00'
        if (scenario === 'cancelBetween') b.input.value = '11:30'
        form.requestSubmit()
        if (scenario === 'cancelBetween') form.requestSubmit()
        rows.push({ scenario, changes, submits, ...(newer ? { newValue: newer.value } : {}) })
        a.destroy(); b?.destroy(); newer?.destroy()
      }
      return rows
    })
    assert.deepEqual(result, [
      { scenario: 'moveInValid', changes: [['a', '10:00'], ['b', '11:30']], submits: [{ prevented: false, fields: [['a', '10:00'], ['b', '11:30']] }] },
      { scenario: 'moveInInvalid', changes: [['a', '10:00']], submits: [{ prevented: true, fields: null }] },
      { scenario: 'cancelBetween', changes: [['a', '10:00'], ['b', '11:30']], submits: [
        { prevented: true, fields: null }, { prevented: false, fields: [['a', '10:00'], ['b', '11:30']] }] },
      { scenario: 'newNormalized', changes: [['a', '10:00']], submits: [{ prevented: false, fields: [['a', '10:00'], ['new', '12:00']] }], newValue: '12:00' },
    ])
  } finally { await browser.close() }
})

test('trusted submit still reconciles sibling drafts without WeakRef support', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const Original = window.WeakRef
      window.WeakRef = undefined
      document.body.replaceChildren()
      const form = document.createElement('form')
      document.body.append(form)
      const changes = [], submits = [], retained = []
      const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30', onChange: value => changes.push(['a', value]) })
      const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: value => {
        changes.push(['b', value]); a.input.value = '10:30'
      } })
      const button = document.createElement('button')
      button.type = 'submit'; button.textContent = 'Save fallback'
      form.append(button)
      form.addEventListener('submit', event => {
        retained.push(event)
        submits.push({ prevented: event.defaultPrevented, fields: [...new FormData(form)] })
        event.preventDefault()
      })
      a.input.value = '10:00'; b.input.value = '11:30'
      window.fallback = { a, b, changes, submits, retained, restore: () => { window.WeakRef = Original } }
    })
    await page.getByRole('button', { name: 'Save fallback' }).click()
    await page.waitForTimeout(30)
    const result = await page.evaluate(() => {
      const { a, b, changes, submits, retained, restore } = fallback
      const result = { changes, submits, retained: retained.length, values: [a.value, b.value] }
      a.destroy(); b.destroy(); restore()
      return result
    })
    assert.deepEqual(result, { changes: [['a', '10:00'], ['b', '11:30'], ['a', '10:30']],
      submits: [{ prevented: false, fields: [['a', '10:30'], ['b', '11:30']] }], retained: 1, values: ['10:30', '11:30'] })
  } finally { await browser.close() }
})

test('nested native requests keep different forms independent and reconcile the original callback edit', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const first = document.createElement('form'), second = document.createElement('form')
      document.body.replaceChildren(first, second)
      const sequence = []
      const a = createDatePickerInput(first, { view: 'time', name: 'a', value: '09:30', onChange: value => {
        sequence.push(['a', value])
        if (value === '10:00') {
          first.requestSubmit() // Native firing-submission-events guard.
          second.requestSubmit()
        }
      } })
      const b = createDatePickerInput(second, { view: 'time', name: 'b', value: '11:00', onChange: value => {
        sequence.push(['b', value])
        a.input.value = '10:30'
      } })
      for (const [name, form] of [['first', first], ['second', second]]) form.addEventListener('submit', event => {
        sequence.push([name, event.defaultPrevented, [...new FormData(form)]])
        event.preventDefault()
      })
      a.input.value = '10:00'; b.input.value = '11:30'
      first.requestSubmit()
      const result = { sequence, values: [a.value, b.value] }
      a.destroy(); b.destroy()
      return result
    })
    assert.deepEqual(result, { sequence: [
      ['a', '10:00'], ['b', '11:30'], ['second', false, [['b', '11:30']]],
      ['a', '10:30'], ['first', false, [['a', '10:30']]],
    ], values: ['10:30', '11:30'] })
  } finally { await browser.close() }
})

test('retained native SubmitEvent does not retain retired participating picker elements', {
  skip: (process.env.BROWSER ?? 'chromium') !== 'chromium',
  timeout: 120000,
}, async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    const fixtureUrl = new URL('./submit-reentrant-retention.html', url).href
    await page.route(fixtureUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="./src/style.css"><body></body>' }))
    await page.goto(fixtureUrl)
    const session = await page.context().newCDPSession(page)
    for (const fallback of [false, true]) {
      await page.evaluate(async fallback => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const OriginalWeakRef = window.WeakRef
        const form = document.createElement('form')
        document.body.append(form)
        class PickerLifetimeInstanceMarker {}
        class PickerLifetimeElementMarker {}
        const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30' })
        const b = createDatePickerInput(form, { view: 'time', name: 'b', value: '11:00', onChange: () => { a.input.value = '10:30' } })
        a.element.marker = new PickerLifetimeInstanceMarker()
        b.element.marker = new PickerLifetimeElementMarker()
        window.retainedSubmitEvents ??= []
        form.addEventListener('submit', event => { retainedSubmitEvents.push(event); event.preventDefault() }, { once: true })
        if (fallback) window.WeakRef = undefined
        window.live = { form, a, b, restore: () => { window.WeakRef = OriginalWeakRef } }
      }, fallback)
      const live = await inspectHeap(session)
      assert.equal(live.counts.PickerLifetimeInstanceMarker, 1, 'positive control A')
      assert.equal(live.counts.PickerLifetimeElementMarker, 1, 'positive control B')
      await page.evaluate(() => {
        const { form, a, b, restore } = live
        a.input.value = '10:00'; b.input.value = '11:30'
        form.requestSubmit()
        a.destroy(); b.destroy(); form.remove()
        restore()
        delete window.live
      })
      await page.waitForTimeout(50)
      const released = await inspectHeap(session)
      assert.deepEqual([released.counts.PickerLifetimeInstanceMarker, released.counts.PickerLifetimeElementMarker], [0, 0],
        fallback ? 'fallback event released elements' : 'weak event released elements')
    }
    assert.equal(await page.evaluate(() => retainedSubmitEvents.length), 2)
    await session.detach()
  } finally { await browser.close() }
})

test('ordinary first-pass fields do not consume the revalidation budget', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.replaceChildren(form)
      let changes = 0
      const fields = Array.from({ length: 70 }, (_, index) => {
        const field = createDatePickerInput(form, { view: 'time', name: 'pick-' + index, value: '09:30',
          onChange: () => { changes++ } })
        field.input.value = '10:00'
        return field
      })
      const submits = []
      form.addEventListener('submit', event => {
        submits.push({ prevented: event.defaultPrevented, fields: [...new FormData(form)].length })
        event.preventDefault()
      })
      form.requestSubmit()
      const result = { changes, submits, allCommitted: fields.every(field => field.value === '10:00') }
      fields.forEach(field => field.destroy())
      return result
    })
    assert.deepEqual(result, { changes: 70, submits: [{ prevented: false, fields: 70 }], allCommitted: true })
  } finally { await browser.close() }
})

test('callback-mounted and previously skipped moved-in fields join the original native submission', async t => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    const requests = []
    await page.route('**/submit-dynamic-receipt', async route => {
      requests.push([...new URLSearchParams(route.request().postData() ?? '')])
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Received</title>' })
    })
    await page.goto(url)
    for (const mode of ['newly-mounted', 'earlier-moved-in']) for (const silent of [false, true]) for (const accepted of [true, false]) {
      await t.test(`${mode}/${silent ? 'silent' : 'input'}/${accepted ? 'valid' : 'invalid'}`, async () => {
        requests.length = 0
        await page.evaluate(async ({ mode, silent, accepted }) => {
          const { createDatePickerInput } = await import('./dist/index.js')
          document.body.replaceChildren()
          const target = document.createElement('iframe')
          target.name = 'dynamic-receipt'; target.hidden = true
          const form = document.createElement('form'), other = document.createElement('form')
          form.method = 'post'; form.action = new URL('submit-dynamic-receipt', location.href).href; form.target = target.name
          document.body.append(target, form, other)
          const changes = [], submits = [], payloads = []
          let b, bHost
          const makeB = host => createDatePickerInput(host, { view: 'time', name: 'b', value: '11:00',
            invalidMessage: 'Picker draft error', onChange: value => changes.push(['b', value]) })
          if (mode === 'earlier-moved-in') {
            bHost = document.createElement('div')
            other.append(bHost)
            b = makeB(bHost) // Registers its submit listener *before* A.
          }
          const a = createDatePickerInput(form, { view: 'time', name: 'a', value: '09:30', onChange: value => {
            changes.push(['a', value])
            if (mode === 'newly-mounted') b = makeB(form)
            else form.append(bHost)
            b.input.value = accepted ? '11:30' : 'not available'
            if (!silent) b.input.dispatchEvent(new Event('input', { bubbles: true }))
          } })
          const button = document.createElement('button')
          button.type = 'submit'; button.name = 'action'; button.value = 'save'
          // Keep the submitter ahead of the subsequently inserted input in
          // document order, regardless of how the new binding joins.
          form.append(button)
          form.addEventListener('submit', event => submits.push({ prevented: event.defaultPrevented, original: event.submitter === button }))
          form.addEventListener('formdata', event => payloads.push([...event.formData]))
          a.input.value = '10:00'
          window.dynamic = { form, button, a, changes, submits, payloads, b: () => b }
        }, { mode, silent, accepted })
        const response = accepted ? page.waitForResponse('**/submit-dynamic-receipt') : null
        await page.evaluate(() => dynamic.form.requestSubmit(dynamic.button))
        if (response) await response
        const result = await page.evaluate(() => {
          const { a, changes, submits, payloads } = dynamic
          const b = dynamic.b()
          const result = { changes, submits, payloads, a: a.value,
            b: { value: b.value, text: b.input.value, valid: b.input.validity.valid, message: b.input.validationMessage } }
          a.destroy(); b.destroy()
          return result
        })
        const expectedPayload = [['a', '10:00'], ['action', 'save'], ['b', '11:30']]
        assert.deepEqual(result, {
          changes: accepted ? [['a', '10:00'], ['b', '11:30']] : [['a', '10:00']],
          submits: [{ prevented: !accepted, original: true }],
          payloads: accepted ? [expectedPayload] : [],
          a: '10:00', b: accepted ? { value: '11:30', text: '11:30', valid: true, message: '' }
            : { value: '11:00', text: 'not available', valid: false, message: 'Picker draft error' },
        })
        assert.deepEqual(requests, accepted ? [expectedPayload] : [])
      })
    }
  } finally { await browser.close() }
})

test('newly associated finite callback chain commits, validates clean native controls, and remains bounded', async () => {
  const { browser, url } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    await page.goto(url)
    for (const scenario of ['finite', 'required', 'nonconvergent']) {
      const result = await page.evaluate(async scenario => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const form = document.createElement('form')
        document.body.replaceChildren(form)
        const fields = []
        let changes = 0
        function append(index) {
          const field = createDatePickerInput(form, { view: 'time', name: 'pick-' + index, value: '09:30', onChange: () => {
            changes++
            if ((scenario === 'finite' && index < 2) || scenario === 'nonconvergent') {
              append(index + 1).input.value = '10:00'
            }
            if (scenario === 'required' && index === 0) {
              const required = createDatePickerInput(form, { view: 'time', name: 'required', value: null })
              required.input.required = true
              fields.push(required)
            }
          } })
          fields.push(field)
          return field
        }
        const first = append(0)
        first.input.value = '10:00'
        const submits = []
        form.addEventListener('submit', event => {
          submits.push({ prevented: event.defaultPrevented, fields: event.defaultPrevented ? null : [...new FormData(form)] })
          event.preventDefault()
        })
        form.requestSubmit()
        const result = { changes, submits, count: fields.length,
          last: { model: fields.at(-1).value, text: fields.at(-1).input.value } }
        fields.forEach(field => field.destroy())
        return result
      }, scenario)
      if (scenario === 'finite') assert.deepEqual(result, { changes: 3, submits: [{ prevented: false,
        fields: [['pick-0', '10:00'], ['pick-1', '10:00'], ['pick-2', '10:00']] }], count: 3, last: { model: '10:00', text: '10:00' } })
      else if (scenario === 'required') assert.deepEqual(result, { changes: 1, submits: [{ prevented: true, fields: null }],
        count: 2, last: { model: null, text: '' } })
      else assert.deepEqual(result, { changes: 65, submits: [{ prevented: true, fields: null }],
        count: 66, last: { model: '09:30', text: '10:00' } })
    }
  } finally { await browser.close() }
})
