import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { launchTestBrowser } from './browser-support.mjs'
let browser,url
before(async()=>{({browser,url}=await launchTestBrowser())})
after(async()=>{await browser?.close()})
test('editable inputs validate before native form submission and reset committed state',async()=>{
 const page=await browser.newPage({timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {createDatePickerInput}=await import('./dist/index.js')
    const form=document.createElement('form');document.body.append(form)
    const changes=[]
    const field=createDatePickerInput(form,{view:'time',name:'time',value:'09:30',options:{minuteStep:15},onChange:(value,reason)=>changes.push([value,reason])})
    const accepted=[]
    form.addEventListener('submit',e=>{if(!e.defaultPrevented)accepted.push(new FormData(form).get('time'));e.preventDefault()})
    const enter=value=>{field.input.value=value;field.input.dispatchEvent(new Event('input',{bubbles:true}));form.requestSubmit()}
    enter('09:31');const invalid=!field.input.validity.valid
    enter('09:45');enter('09:45')
    form.reset();await new Promise(resolve=>setTimeout(resolve,30))
    const result={accepted,invalid,reset:field.value,changes}
    field.destroy();field.destroy();form.remove()
    return result
  })
  assert.deepEqual(result,{accepted:['09:45','09:45'],invalid:true,reset:'09:30',changes:[['09:45','input'],['09:30','reset']]})
 }finally{await page.close()}
})
test('text date panel never exposes years the input cannot format',async()=>{
 const page=await browser.newPage({timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {createDatePickerInput,localDate}=await import('./dist/index.js')
    const host=document.createElement('div');document.body.append(host)
    const field=createDatePickerInput(host,{format:'iso',value:localDate(9999,11,31),options:{inline:true,futureYears:5}})
    const years=[...host.querySelectorAll('[role="listbox"][aria-label="Year"] [role="option"]')].map(e=>Number(e.textContent))
    const before=field.input.value
    field.value=localDate(10001,0,1)
    const after=field.input.value
    field.destroy();host.remove();return {before,after,max:Math.max(...years)}
  })
  assert.deepEqual(result,{before:'9999-12-31',after:'9999-12-31',max:9999})
 }finally{await page.close()}
})

test('editable wheel accepts a repeated wall minute when only the later occurrence fits',async()=>{
 const page=await browser.newPage({timezoneId:'America/New_York'})
 try {
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {createDatePickerInput}=await import('./dist/index.js')
    const host=document.createElement('div');document.body.append(host)
    const field=createDatePickerInput(host,{format:'iso',options:{enableTime:true,minDate:new Date('2024-11-03T06:00:00Z'),maxDate:new Date('2024-11-03T06:59:00Z')}})
    field.input.value='2024-11-03T01:45'
    field.input.dispatchEvent(new Event('input',{bubbles:true}))
    field.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
    const result={value:field.value?.toISOString(),text:field.input.value,valid:field.input.validity.valid}
    field.destroy();host.remove();return result
  })
  assert.deepEqual(result,{value:'2024-11-03T06:45:00.000Z',text:'2024-11-03T01:45',valid:true})
 }finally{await page.close()}
})


test('editable form listeners follow tree moves on interaction and explicit refresh', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const detached = document.createElement('div')
      const field = createDatePickerInput(detached, { view: 'time', name: 'time', value: '09:30' })
      const outer = document.createElement('div')
      document.body.append(outer)
      const shadow = outer.attachShadow({ mode: 'open' })
      const form = document.createElement('form')
      shadow.append(form)
      form.append(detached)
      const accepted = []
      form.addEventListener('submit', event => {
        if (!event.defaultPrevented) accepted.push(new FormData(form).get('time'))
        event.preventDefault()
      })
      field.input.value = '10:15'
      field.input.dispatchEvent(new Event('input', { bubbles: true }))
      form.requestSubmit()
      const committed = field.value
      const another = document.createElement('div')
      document.body.append(another)
      const second = another.attachShadow({ mode: 'closed' })
      const newForm = document.createElement('form')
      second.append(newForm)
      newForm.append(detached)
      field.refreshFormOwner()
      newForm.reset()
      await new Promise(resolve => setTimeout(resolve, 30))
      const reset = field.value
      field.destroy()
      outer.remove()
      another.remove()
      return { accepted, committed, reset }
    })
    assert.deepEqual(result, { accepted: ['10:15'], committed: '10:15', reset: '09:30' })
  } finally { await page.close() }
})


test('deferred native reset does not overwrite newer values or drafts', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.append(form)
      const changes = []
      const field = createDatePickerInput(form, { view: 'time', name: 'time', value: '09:30',
        onChange: (value, reason) => changes.push([value, reason]) })
      const tick = () => new Promise(resolve => setTimeout(resolve, 30))
      const read = () => [field.value, field.input.value]
      const edit = text => {
        field.input.value = text
        field.input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      try {
        field.value = '10:00'
        form.reset()
        field.value = '11:00'
        await tick()
        const afterSet = read()
        form.addEventListener('reset', () => { field.value = '12:00' }, { once: true })
        form.reset()
        await tick()
        const duringReset = read()
        form.reset()
        edit('13:15')
        await tick()
        const afterEdit = read()
        field.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        const committed = read()
        form.reset()
        form.addEventListener('reset', event => event.preventDefault(), { once: true })
        form.reset()
        await tick()
        const resetThenCanceled = read()
        return { afterSet, duringReset, afterEdit, committed, resetThenCanceled, changes }
      } finally { field.destroy(); form.remove() }
    })
    assert.deepEqual(result, {
      afterSet: ['11:00', '11:00'],
      duringReset: ['12:00', '12:00'],
      afterEdit: ['12:00', '13:15'],
      committed: ['13:15', '13:15'],
      resetThenCanceled: ['09:30', '09:30'],
      changes: [['13:15', 'input'], ['09:30', 'reset']],
    })
  } finally { await page.close() }
})


test('requestSubmit immediately after reset reconciles model and form, including invalid drafts', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const host = document.createElement('div')
      document.body.append(host)
      const shadow = host.attachShadow({ mode: 'closed' })
      const form = document.createElement('form')
      shadow.append(form)
      const changes = []
      const field = createDatePickerInput(form, { view: 'time', name: 'time', value: '09:30',
        onChange: (value, reason) => changes.push([value, reason]) })
      const submissions = []
      form.addEventListener('submit', event => {
        if (!event.defaultPrevented) submissions.push([field.value, new FormData(form).get('time')])
        event.preventDefault()
      })
      const edit = text => {
        field.input.value = text
        field.input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const invalid = () => {
        edit('bad')
        field.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      }
      try {
        field.value = '10:00'
        edit('10:45')
        form.reset()
        form.requestSubmit()
        field.value = '11:00'
        invalid()
        form.reset()
        form.requestSubmit()
        field.value = '12:00'
        invalid()
        form.addEventListener('reset', event => event.preventDefault(), { once: true })
        form.reset()
        form.requestSubmit()
        const canceled = [field.value, field.input.value, field.input.validity.valid]
        form.reset()
        field.value = '13:00'
        form.requestSubmit()
        await new Promise(resolve => setTimeout(resolve, 30))
        return { submissions, canceled, final: [field.value, field.input.value], changes }
      } finally { field.destroy(); host.remove() }
    })
    assert.deepEqual(result, {
      submissions: [['09:30', '09:30'], ['09:30', '09:30'], ['13:00', '13:00']],
      canceled: ['12:00', 'bad', false],
      final: ['13:00', '13:00'],
      changes: [['09:30', 'reset'], ['09:30', 'reset']],
    })
  } finally { await page.close() }
})


test('flushFormReset synchronizes direct FormData reads without settling a reset still in dispatch', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.append(form)
      const changes = []
      const other = document.createElement('input')
      other.name = 'time'; other.defaultValue = 'unrelated'
      form.append(other)
      const field = createDatePickerInput(form, { view: 'time', name: 'time', value: '09:30',
        onChange: (value, reason) => changes.push([value, reason]) })
      const read = () => ({ value: field.value, form: new FormData(form).getAll('time') })
      let inside
      try {
        field.value = '11:00'
        form.addEventListener('reset', event => {
          field.flushFormReset()
          inside = field.value
          field.value = '12:00'
        }, { once: true })
        form.reset()
        field.flushFormReset()
        const superseded = read()
        form.addEventListener('reset', event => event.preventDefault(), { once: true })
        form.reset(); field.flushFormReset()
        const canceled = read()
        form.reset(); field.flushFormReset(); field.flushFormReset()
        const reset = read()
        await new Promise(resolve => setTimeout(resolve, 30))
        return { inside, superseded, canceled, reset, changes, final: read() }
      } finally { field.destroy(); form.remove() }
    })
    assert.deepEqual(result, {
      inside: '11:00',
      superseded: { value: '12:00', form: ['unrelated', '12:00'] },
      canceled: { value: '12:00', form: ['unrelated', '12:00'] },
      reset: { value: '09:30', form: ['unrelated', '09:30'] },
      changes: [['09:30', 'reset']],
      final: { value: '09:30', form: ['unrelated', '09:30'] },
    })
  } finally { await page.close() }
})

test('a canceled native popover opening leaves the editable field closed and retryable', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const field = createDatePickerInput(document.body, { view: 'time', value: '12:00' })
      const panel = document.getElementById(field.input.getAttribute('aria-controls'))
      const state = () => [field.input.getAttribute('aria-expanded'), panel.hidden, panel.matches(':popover-open')]
      try {
        panel.addEventListener('beforetoggle', event => event.preventDefault(), { once: true })
        field.open()
        const canceled = state()
        field.open()
        return [canceled, state()]
      } finally { field.destroy() }
    })
    assert.deepEqual(result, [['false', true, false], ['true', false, true]])
  } finally { await page.close() }
})

test('closing a native popover from the host synchronizes the input and allows reopening', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const field = createDatePickerInput(document.body, { view: 'time', value: '12:00' })
      const panel = document.getElementById(field.input.getAttribute('aria-controls'))
      try {
        field.open()
        const hidden = new Promise(resolve => panel.addEventListener('toggle', resolve, { once: true }))
        panel.hidePopover()
        await hidden
        const closed = [field.input.getAttribute('aria-expanded'), panel.hidden]
        field.open()
        return [closed, panel.matches(':popover-open')]
      } finally { field.destroy() }
    })
    assert.deepEqual(result, [['false', true], true])
  } finally { await page.close() }
})

test('a completed native host close can be reopened before its queued toggle', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    const location = new URL('popover-harness.html', url).href
    await page.route(location, route => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="en"><link rel="stylesheet" href="./src/style.css"><body></body></html>',
    }))
    await page.goto(location)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const observations = []
      for (const tree of ['light', 'closed']) for (const view of ['wheel', 'calendar', 'time', 'period']) {
        const outer = document.createElement('div')
        document.body.append(outer)
        const root = tree === 'light' ? outer : outer.attachShadow({ mode: 'closed' })
        if (tree === 'closed') {
          const style = document.createElement('link')
          style.rel = 'stylesheet'
          style.href = './src/style.css'
          const loaded = new Promise(resolve => style.addEventListener('load', resolve, { once: true }))
          root.append(style)
          await loaded
        }
        const host = document.createElement('div')
        root.append(host)
        const value = view === 'time' ? '12:30' : view === 'period' ? '2026-09' : new Date(2026, 8, 15)
        const changes = []
        const field = createDatePickerInput(host, { view, value, onChange: (_value, reason) => changes.push(reason) })
        const panel = field.element.querySelector('.sdp-date-input__panel')
        const state = () => [
          field.input.getAttribute('aria-expanded'), panel.hidden,
          panel.matches(':popover-open'), panel.getClientRects().length > 0,
        ]
        let openings = 0
        panel.addEventListener('beforetoggle', event => { if (event.newState === 'open') openings++ })
        try {
          // Reentrant open during the native opening itself must remain a no-op.
          panel.addEventListener('beforetoggle', () => field.open(), { once: true })
          field.open()
          const initial = state()
          field.open()
          const idempotent = state()
          const beforeCloseCount = openings
          const toggled = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Native popover toggle was not delivered')), 10_000)
            panel.addEventListener('toggle', event => { clearTimeout(timeout); resolve(event) }, { once: true })
          })
          panel.hidePopover()
          const nativeClosed = !panel.matches(':popover-open')
          // The host's native close has finished, but its queued notification
          // has not yet been delivered. The explicit new request must win.
          field.open()
          const reopened = state()
          await toggled
          const settled = state()
          const afterReopenCount = openings
          // The same early reopen can still be canceled by the native host.
          panel.hidePopover()
          panel.addEventListener('beforetoggle', event => event.preventDefault(), { once: true })
          field.open()
          const canceled = state()
          field.open()
          const recovered = state()
          field.close()
          const closed = state()
          observations.push({ tree, view, initial, idempotent, beforeCloseCount, nativeClosed,
            reopened, settled, afterReopenCount, canceled, recovered, closed, changes, unchanged: field.value instanceof Date
              ? field.value.getTime() === value.getTime() : field.value === value })
        } finally { field.destroy(); outer.remove() }
      }
      return observations
    })
    const open = ['true', false, true, true]
    const closed = ['false', true, false, false]
    assert.deepEqual(result, ['light', 'closed'].flatMap(tree =>
      ['wheel', 'calendar', 'time', 'period'].map(view => ({
        tree, view, initial: open, idempotent: open, beforeCloseCount: 1, nativeClosed: true,
        reopened: open, settled: open, afterReopenCount: 2, canceled: closed, recovered: open,
        closed, changes: [], unchanged: true,
      }))))
  } finally { await page.close() }
})

test('submit and Enter validate the actual field text even without input events', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.append(form)
      const changes = []
      const field = createDatePickerInput(form, {
        name: 'time', view: 'time', value: '09:30', options: { minuteStep: 15 },
        onChange: (value, reason) => changes.push([value, reason]),
      })
      const accepted = []
      form.addEventListener('submit', event => {
        if (!event.defaultPrevented) accepted.push([new FormData(form).get('time'), field.value])
        event.preventDefault()
      })
      try {
        field.input.value = '09:45'
        form.requestSubmit()
        field.input.value = '10:00'
        field.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        field.input.value = '10:01'
        form.requestSubmit()
        return { accepted, changes, valid: field.input.validity.valid, value: field.value }
      } finally { field.destroy(); form.remove() }
    })
    assert.deepEqual(result, {
      accepted: [['09:45', '09:45']], changes: [['09:45', 'input'], ['10:00', 'input']],
      valid: false, value: '10:00',
    })
  } finally { await page.close() }
})

test('close during beforetoggle leaves no visible or expanded popover', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const field = createDatePickerInput(document.body, { view: 'time', value: '12:00' })
      const panel = document.getElementById(field.input.getAttribute('aria-controls'))
      const state = () => [field.input.getAttribute('aria-expanded'), panel.hidden, panel.matches(':popover-open')]
      try {
        panel.addEventListener('beforetoggle', () => field.close(), { once: true })
        field.open()
        const closed = state()
        field.open()
        const reopened = state()
        field.close()
        return [closed, reopened, state()]
      } finally { field.destroy() }
    })
    assert.deepEqual(result, [['false', true, false], ['true', false, true], ['false', true, false]])
  } finally { await page.close() }
})

for (const scenario of ['silent corrections', 'post-reset edits']) {
  test(scenario + ' take precedence over a stale draft when submitting a form', async () => {
    const page = await browser.newPage()
    try {
      await page.goto(url)
      const result = await page.evaluate(async scenario => {
        const { createDatePickerInput } = await import('./dist/index.js')
        const form = document.createElement('form')
        document.body.append(form)
        const field = createDatePickerInput(form, {
          name: 'time', view: 'time', value: '09:30', options: { minuteStep: 15 },
        })
        const accepted = []
        form.addEventListener('submit', event => {
          if (!event.defaultPrevented) accepted.push([new FormData(form).get('time'), field.value])
          event.preventDefault()
        })
        try {
          if (scenario === 'silent corrections') {
            field.input.value = '10:01'
            form.requestSubmit()
            if (field.input.validity.valid) throw new Error('an invalid time was accepted')
          } else {
            field.value = '10:30'
            form.reset()
          }
          field.input.value = '11:00'
          form.requestSubmit()
          await new Promise(resolve => setTimeout(resolve, 0))
          return [accepted, field.input.value, field.value, field.input.validity.valid]
        } finally { field.destroy(); form.remove() }
      }, scenario)
      assert.deepEqual(result, [[['11:00', '11:00']], '11:00', '11:00', true])
    } finally { await page.close() }
  })
}

test('Escape discards a silent edit even with the panel closed, but leaves a clean field alone', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const field = createDatePickerInput(document.body, { view: 'time', value: '12:00' })
      const escape = () => field.input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true,
      }))
      try {
        field.input.value = '12:30'
        const handled = !escape()
        return [handled, field.input.value, field.value, escape()]
      } finally { field.destroy() }
    })
    assert.deepEqual(result, [true, '12:00', '12:00', true])
  } finally { await page.close() }
})

test('Escape after a form reset keeps the native default and the reset notification', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const form = document.createElement('form')
      document.body.append(form)
      const changes = []
      const field = createDatePickerInput(form, {
        view: 'time', value: '12:00', onChange: (value, reason) => changes.push([value, reason]),
      })
      try {
        field.value = '13:00'
        form.reset()
        field.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        field.flushFormReset()
        return [field.input.value, field.value, changes]
      } finally { field.destroy(); form.remove() }
    })
    assert.deepEqual(result, ['12:00', '12:00', [['12:00', 'reset']]])
  } finally { await page.close() }
})

// A native reset's default action can change the DOM again before an earlier
// canceled reset's delayed reconciliation. The earlier task must not treat a
// later completed reset's text as a programmatic edit.
test('consecutive native resets reconcile cancellation and completion in event order', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const cases = []
      for (const canceled of [[true, false], [false, true], [false, false], [true, true]]) {
        for (const settlement of ['flush', 'timer', 'submit']) {
          const form = document.createElement('form')
          document.body.append(form)
          const changes = [], submissions = []
          const field = createDatePickerInput(form, { view: 'time', name: 'time', value: '09:30',
            onChange: (value, reason) => changes.push([value, reason]) })
          form.addEventListener('submit', event => {
            if (!event.defaultPrevented) submissions.push([field.value, new FormData(form).get('time')])
            event.preventDefault()
          })
          try {
            field.value = '11:00'
            for (const cancel of canceled) {
              if (cancel) form.addEventListener('reset', event => event.preventDefault(), { once: true })
              form.reset()
            }
            if (settlement === 'flush') field.flushFormReset()
            else if (settlement === 'timer') await new Promise(resolve => setTimeout(resolve, 30))
            else form.requestSubmit()
            cases.push({ canceled, settlement, value: field.value, text: field.input.value,
              submitted: new FormData(form).get('time'), changes, submissions })
          } finally { field.destroy(); form.remove() }
        }
      }
      return cases
    })
    for (const { canceled, settlement, ...row } of result) {
      const reset = canceled.includes(false)
      const expected = reset ? '09:30' : '11:00'
      assert.deepEqual(row, { value: expected, text: expected, submitted: expected,
        changes: reset ? [[expected, 'reset']] : [], submissions: settlement === 'submit' ? [[expected, expected]] : [] },
      `cancellation=${canceled} settlement=${settlement}`)
    }
  } finally { await page.close() }
})

test('native calendar reset retains the last valid selection when its baseline becomes unavailable', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(error.message))
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const day = value => new Date(2026, 5, value)
      const cases = []
      for (const [mode, initial, current] of [
        ['single', day(15), day(19)],
        ['multiple', [day(15), day(16)], [day(19), day(20)]],
        ['range', { start: day(14), end: day(16) }, { start: day(19), end: day(21) }],
      ]) {
        for (const settle of ['timer', 'flush', 'submit']) {
          const form = document.createElement('form')
          document.body.append(form)
          const changes = []
          const submissions = []
          const errors = []
          let blocked = false
          const field = createDatePickerInput(form, {
            view: 'calendar', format: 'iso', name: 'date', value: initial,
            options: { mode, disabledDate: date => blocked && date.getMonth() === 5 && date.getDate() === 15 },
            onChange: (value, reason) => changes.push([JSON.stringify(value), reason]),
          })
          const read = () => ({
            value: JSON.stringify(field.value), text: field.input.value,
            form: new FormData(form).get('date'), valid: field.input.validity.valid,
            ariaInvalid: field.input.getAttribute('aria-invalid'),
          })
          form.addEventListener('submit', event => {
            if (!event.defaultPrevented) submissions.push(read())
            event.preventDefault()
          })
          const reset = async () => {
            form.reset()
            try {
              if (settle === 'timer') await new Promise(resolve => setTimeout(resolve, 30))
              else if (settle === 'flush') field.flushFormReset()
              else form.requestSubmit()
            } catch (error) { errors.push(error.message) }
          }
          try {
            const baseline = read()
            field.value = current
            const retained = read()
            // An invalid draft must not survive the completed native reset.
            field.input.value = 'invalid'
            field.input.dispatchEvent(new Event('input', { bubbles: true }))
            form.requestSubmit()
            const invalidDraft = !field.input.validity.valid
            blocked = true
            await reset()
            const rejected = read()
            const rejectedChanges = [...changes]
            blocked = false
            await reset()
            const recovered = read()
            await reset()
            cases.push({ mode, settle, baseline, retained, invalidDraft, rejected, rejectedChanges,
              recovered, final: read(), changes, submissions, errors })
          } finally { field.destroy(); form.remove() }
        }
      }
      return cases
    })
    for (const row of result) {
      const context = `${row.mode}/${row.settle}`
      assert.equal(row.invalidDraft, true, context)
      assert.deepEqual(row.errors, [], context)
      assert.deepEqual(row.rejected, row.retained, context)
      assert.deepEqual(row.rejectedChanges, [], context)
      assert.deepEqual(row.recovered, row.baseline, context)
      assert.deepEqual(row.final, row.baseline, context)
      assert.deepEqual(row.changes, [[row.baseline.value, 'reset']], context)
      assert.deepEqual(row.submissions, row.settle === 'submit'
        ? [row.retained, row.baseline, row.baseline] : [], context)
    }
    assert.deepEqual(pageErrors, [])
  } finally { await page.close() }
})

test('calendar reset rejection preserves a newer value and propagates an unrelated predicate error', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const result = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const day = value => new Date(2026, 5, value)
      const form = document.createElement('form')
      document.body.append(form)
      let action = null
      const suppliedError = new RangeError('host predicate error')
      const changes = []
      let field
      field = createDatePickerInput(form, {
        view: 'calendar', format: 'iso', name: 'date', value: day(15),
        options: { disabledDate: date => {
          if (date.getMonth() !== 5 || date.getDate() !== 15) return false
          if (action === 'replace') {
            action = null
            field.value = day(17)
            return true
          }
          if (action === 'throw') throw suppliedError
          return false
        } },
        onChange: (value, reason) => changes.push([value.getDate(), reason]),
      })
      const state = () => [field.value.getDate(), field.input.value, new FormData(form).get('date'), [...changes]]
      try {
        field.value = day(19)
        action = 'replace'
        form.reset()
        let replacementError = null
        try { field.flushFormReset() } catch (error) { replacementError = error.message }
        const replaced = state()
        action = 'throw'
        form.reset()
        let sameError = false
        try { field.flushFormReset() } catch (error) { sameError = error === suppliedError }
        return { replacementError, replaced, sameError }
      } finally { field.destroy(); form.remove() }
    })
    assert.deepEqual(result, { replacementError: null,
      replaced: [17, '2026-06-17', '2026-06-17', []], sameError: true })
  } finally { await page.close() }
})

test('native form submission excludes effectively disabled picker drafts without blocking or committing them', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    const fixture = new URL('disabled-form-fixture.html', url).href
    await page.route(fixture, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
    await page.goto(fixture)
    const rows = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const date = day => new Date(2026, 1, day)
      const cases = [
        { view: 'wheel', value: date(1), initial: '2026-02-01', next: '2026-02-02', later: '2026-02-03' },
        { view: 'calendar', value: date(1), initial: '2026-02-01', next: '2026-02-02', later: '2026-02-03' },
        { view: 'time', value: '09:30', initial: '09:30', next: '09:45', later: '10:00' },
        { view: 'period', value: '2026-02', initial: '2026-02', next: '2026-03', later: '2026-04' },
      ]
      const rows = []
      for (const tree of ['light', 'closed']) for (const mode of ['input', 'fieldset', 'legend']) {
        for (const item of mode === 'legend' ? cases.filter(item => item.view === 'time') : cases) {
          const host = document.createElement('div')
          document.body.append(host)
          const root = tree === 'closed' ? host.attachShadow({ mode: 'closed' }) : host
          const form = document.createElement('form')
          const fieldset = document.createElement('fieldset')
          const marker = document.createElement('input')
          marker.name = 'marker'; marker.defaultValue = 'present'
          form.append(marker, fieldset); root.append(form)
          const mount = mode === 'legend' ? fieldset.appendChild(document.createElement('legend')) : fieldset
          const changes = [], submissions = []
          const asText = value => value instanceof Date ? value.toISOString().slice(0, 10) : value
          const field = createDatePickerInput(mount, { view: item.view, format: 'iso', name: 'pick', value: item.value,
            onChange: (value, reason) => changes.push([asText(value), reason]) })
          const edit = text => { field.input.value = text; field.input.dispatchEvent(new Event('input', { bubbles: true })) }
          const disable = flag => { if (mode === 'input') field.input.disabled = flag; else fieldset.disabled = flag }
          form.addEventListener('submit', event => {
            if (!event.defaultPrevented) {
              const data = new FormData(form)
              submissions.push([asText(field.value), data.get('pick'), data.get('marker')])
            }
            event.preventDefault()
          })
          const read = () => ({ value: asText(field.value), text: field.input.value, valid: field.input.validity.valid,
            disabled: field.input.matches(':disabled'), willValidate: field.input.willValidate,
            formValue: new FormData(form).get('pick'), changes: [...changes] })
          try {
            if (mode === 'legend') {
              disable(true); edit(item.next); form.requestSubmit()
              rows.push({ tree, mode, view: item.view, initial: item.initial, next: item.next, exception: read(), submissions })
              continue
            }
            edit('invalid'); form.requestSubmit()
            const rejected = read()
            disable(true); form.requestSubmit()
            const disabledInvalid = read()
            disable(false); form.requestSubmit()
            const enabledInvalid = read()
            edit(item.next); form.requestSubmit()
            const enabledValid = read()
            edit(item.later); disable(true); form.requestSubmit()
            const disabledValid = read()
            disable(false); form.requestSubmit()
            const final = read()
            disable(true); form.reset(); form.requestSubmit()
            const disabledReset = read()
            disable(false); form.requestSubmit()
            rows.push({ tree, mode, view: item.view, initial: item.initial, next: item.next, later: item.later,
              rejected, disabledInvalid, enabledInvalid, enabledValid, disabledValid, final, disabledReset, afterReset: read(), submissions })
          } finally { field.destroy(); host.remove() }
        }
      }
      return rows
    })
    assert.equal(rows.length, 18)
    const failures = []
    for (const row of rows) {
      try {
        const label = `${row.tree}/${row.mode}/${row.view}`
        const { initial, next, later } = row
        const nextChange = [[next, 'input']]
        if (row.mode === 'legend') {
          assert.deepEqual(row.exception, { value: next, text: next, valid: true, disabled: false,
            willValidate: true, formValue: next, changes: nextChange }, label)
          assert.deepEqual(row.submissions, [[next, next, 'present']], label)
          continue
        }
        const rejected = { value: initial, text: 'invalid', valid: false, disabled: false,
          willValidate: true, formValue: 'invalid', changes: [] }
        assert.deepEqual(row.rejected, rejected, label)
        assert.deepEqual(row.disabledInvalid, { ...rejected, disabled: true, willValidate: false, formValue: null }, label)
        assert.deepEqual(row.enabledInvalid, rejected, label)
        assert.deepEqual(row.enabledValid, { value: next, text: next, valid: true, disabled: false,
          willValidate: true, formValue: next, changes: nextChange }, label)
        assert.deepEqual(row.disabledValid, { value: next, text: later, valid: true, disabled: true,
          willValidate: false, formValue: null, changes: nextChange }, label)
        assert.deepEqual(row.final, { value: later, text: later, valid: true, disabled: false,
          willValidate: true, formValue: later, changes: [...nextChange, [later, 'input']] }, label)
        const resetChanges = [...nextChange, [later, 'input'], [initial, 'reset']]
        assert.deepEqual(row.disabledReset, { value: initial, text: initial, valid: true, disabled: true,
          willValidate: false, formValue: null, changes: resetChanges }, label)
        assert.deepEqual(row.afterReset, { value: initial, text: initial, valid: true, disabled: false,
          willValidate: true, formValue: initial, changes: resetChanges }, label)
        assert.deepEqual(row.submissions, [[initial, null, 'present'], [next, next, 'present'],
          [next, null, 'present'], [later, later, 'present'], [initial, null, 'present'], [initial, initial, 'present']], label)
      } catch (error) { failures.push({ case: `${row.tree}/${row.mode}/${row.view}`, message: error.message }) }
    }
    assert.deepEqual(failures, [])
  } finally { await page.close() }
})

test('native submission revalidates text normalized by an editable picker', async () => {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  try {
    await page.goto(url)
    const rows = await page.evaluate(async () => {
      const { createDatePickerInput } = await import('./dist/index.js')
      const date = day => new Date(2026, 5, day)
      const cases = [
        { view: 'wheel', value: date(15), next: '2026-06-16' },
        { view: 'calendar', value: date(15), next: '2026-06-16' },
        { view: 'time', value: '09:30', next: '10:00' },
        { view: 'period', value: '2026-06', next: '2026-07' },
      ]
      const result = []
      for (const { view, value, next } of cases) {
        for (const tree of ['light', 'closed']) {
          for (const scenario of ['required', 'optional', 'valid', 'pattern', 'noValidate', 'formNoValidate', 'invalidBypass']) {
            const outer = document.createElement('div')
            document.body.append(outer)
            const root = tree === 'closed' ? outer.attachShadow({ mode: 'closed' }) : outer
            const form = document.createElement('form')
            root.append(form)
            const changes = []
            const modelText = value => value instanceof Date ? value.toISOString().slice(0, 10) : value
            const field = createDatePickerInput(form, {
              view, value, format: 'iso', name: 'pick', onChange: (value, reason) => changes.push([modelText(value), reason]),
            })
            const initial = modelText(field.value)
            const submitter = document.createElement('button')
            submitter.type = 'submit'
            form.append(submitter)
            const submissions = []
            form.addEventListener('submit', event => {
              submissions.push({ prevented: event.defaultPrevented, text: new FormData(form).get('pick'), valid: field.input.validity.valid })
              event.preventDefault()
            })
            try {
              field.input.required = scenario !== 'optional'
              if (scenario === 'pattern') field.input.pattern = ' .*'
              if (scenario === 'noValidate' || scenario === 'invalidBypass') form.noValidate = true
              if (scenario === 'formNoValidate') submitter.formNoValidate = true
              field.input.value = scenario === 'valid' || scenario === 'pattern' ? ` ${next} `
                : scenario === 'invalidBypass' ? 'invalid' : '   '
              const before = field.input.validity.valid
              form.requestSubmit(submitter)
              result.push({ view, tree, scenario, initial, next, before, submissions,
                text: field.input.value, value: modelText(field.value), valid: field.input.validity.valid, changes })
            } finally { field.destroy(); outer.remove() }
          }
        }
      }
      return result
    })
    assert.equal(rows.length, 56)
    for (const row of rows) {
      const { view, tree, scenario, initial, next } = row
      const label = `${view}/${tree}/${scenario}`
      const typedValue = scenario === 'valid' || scenario === 'pattern'
      const invalid = scenario === 'invalidBypass'
      const valid = scenario === 'optional' || scenario === 'valid'
      const prevented = scenario === 'required' || scenario === 'pattern' || invalid
      const text = typedValue ? next : invalid ? 'invalid' : ''
      assert.deepEqual({ before: row.before, text: row.text, value: row.value, valid: row.valid,
        changes: row.changes, submissions: row.submissions }, {
        before: true, text, value: typedValue ? next : invalid ? initial : null, valid,
        changes: invalid ? [] : [[typedValue ? next : null, typedValue ? 'input' : 'clear']],
        submissions: [{ prevented, text, valid }],
      }, label)
    }
  } finally { await page.close() }
})

for (const view of ['calendar', 'period']) {
  test(`editable ${view} selection returns focus unless onChange moved it to another field`, async () => {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    try {
      const fixture = new URL('input-selection-handoff.html', url).href
      await page.route(fixture, route => route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><main></main><label>Next field <input id="next"></label>' }))
      for (const tree of ['light', 'shadow']) for (const inline of [false, true]) for (const redirect of [false, true]) {
        await page.goto(fixture)
        await page.evaluate(async ({ view, tree, inline, redirect }) => {
          const { createDatePickerInput } = await import('./dist/index.js')
          const parent = document.querySelector('main')
          const root = tree === 'shadow' ? parent.attachShadow({ mode: 'open' }) : parent
          const host = root.appendChild(document.createElement('div'))
          createDatePickerInput(host, {
            view, format: 'iso', value: view === 'period' ? '2026-03' : new Date(2026, 2, 1),
            options: { inline },
            onChange() { if (redirect) document.querySelector('#next').focus() },
          })
        }, { view, tree, inline, redirect })
        const input = page.locator('main input')
        if (!inline) await input.click()
        const next = view === 'period' ? page.locator('button[value="2026-04"]')
          : page.getByRole('button', { name: 'Monday, March 2, 2026' })
        await next.click()
        const label = JSON.stringify({ view, tree, inline, redirect })
        assert.equal(await input.inputValue(), view === 'period' ? '2026-04' : '2026-03-02', label)
        assert.equal(await input.getAttribute('aria-expanded'), inline ? null : 'false', label)
        assert.equal(await page.locator(redirect ? '#next' : 'main input').evaluate(el => el.matches(':focus')), true, label)
      }
    } finally { await page.close() }
  })
}
