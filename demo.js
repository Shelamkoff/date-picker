import { DatePicker, CalendarDatePicker, TimePicker, createPeriodPicker, createDatePickerInput, formatDateText } from './dist/index.js'
import { mountSelect } from '@palmui/select'

const byId = id => document.getElementById(id)

// The selection components own their popup, keyboard and accessibility state.
const selections = {
  'cal-mode': 'range', 'cal-locale': 'en-GB',
  'opt-month-display': 'short', 'opt-step': '5', 'opt-rows': '3',
}
const mountSetting = (id, label, options, apply) => mountSelect(byId(id), {
  label, options: options.map(([value, label]) => ({ value, label })),
  modelValue: selections[id], searchable: false, nullable: false, toggleSelect: false,
  appearance: 'filled', onChange(value) {
    if (typeof value !== 'string' || value === selections[id]) return
    selections[id] = value
    apply()
  },
})
const calendarValueText = value => {
  if (value instanceof Date) return formatDateText(value, 'iso');
  if (Array.isArray(value)) return value.map(calendarValueText).join(', ') || '[]';
  if (value && typeof value === 'object') return (value.start ? calendarValueText(value.start) : '—') + ' → ' + (value.end ? calendarValueText(value.end) : '…');
  return 'null';
};
for (const mode of ['single', 'range', 'multiple']) {
  const host = byId('calendar-' + mode);
  const output = byId('calendar-' + mode + '-value');
  const value = mode === 'single' ? new Date(2026, 6, 14)
    : mode === 'range' ? { start: new Date(2026, 6, 13), end: new Date(2026, 6, 17) }
    : [new Date(2026, 6, 14), new Date(2026, 6, 16)]
  const picker = new CalendarDatePicker(host, {
    value, mode, locale: 'en-GB', clearable: true, showToday: true, closeOnSelect: mode === 'single',
    maxSelections: mode === 'multiple' ? 7 : null,
    minRangeDays: 1,
    disabledDate: mode === 'range' ? date => date.getDay() === 0 : null,
    onChange(value) { output.textContent = calendarValueText(value) },
  });
  output.textContent = calendarValueText(picker.value)
}


const liveHost = byId('cal-live')
let livePicker = null
let liveMode = null
let liveInline = null
const civilISO = date => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
const serialise = value => {
  if (value instanceof Date) return civilISO(value)
  if (Array.isArray(value)) return value.map(civilISO)
  if (value && typeof value === 'object') return { start: value.start ? civilISO(value.start) : null, end: value.end ? civilISO(value.end) : null }
  return null
}
const updateLiveOutput = () => { byId('cal-result').textContent = JSON.stringify(serialise(livePicker.value), null, 2) }
function configureLivePicker() {
  const mode = selections['cal-mode']
  const inline = byId('cal-inline').checked
  byId('cal-months').disabled = mode !== 'range'
  const options = {
    mode, inline, locale: selections['cal-locale'], months: mode === 'range' && byId('cal-months').checked ? 2 : 1, monthYearNavigation: true, clearable: true, showToday: true, closeOnSelect: mode === 'single',
    maxSelections: mode === 'multiple' ? 5 : null,
    showWeekNumbers: byId('cal-week').checked,
    fixedWeeks: byId('cal-fixed').checked,
    showOutsideDays: byId('cal-outside').checked,
    disabledDate: byId('cal-weekends').checked ? date => date.getDay() === 0 || date.getDay() === 6 : null,
    onChange() { updateLiveOutput() },
  }
  if (!livePicker || liveMode !== mode || liveInline !== inline) {
    const previous = livePicker && liveMode === mode ? livePicker.value : undefined
    livePicker?.destroy()
    liveHost.replaceChildren()
    try { livePicker = new CalendarDatePicker(liveHost, { ...options, value: previous }) }
    catch (error) {
      if (!(error instanceof RangeError)) throw error
      livePicker = new CalendarDatePicker(liveHost, options)
    }
    liveMode = mode
    liveInline = inline
  } else {
    livePicker.update(options)
  }
  updateLiveOutput()
}
for (const id of ['cal-inline','cal-week','cal-fixed','cal-outside','cal-weekends','cal-months']) {
  byId(id).addEventListener('change', configureLivePicker)
}
configureLivePicker()
mountSetting('cal-mode', 'Selection', [['single','Single'],['range','Range'],['multiple','Multiple']], configureLivePicker)
mountSetting('cal-locale', 'Locale', [['en-GB','English (UK)'],['en-US','English (US)'],['ru-RU','Русский'],['ar-EG','العربية']], configureLivePicker)

const formatOutput = (value, time = false) => value ? formatDateText(value, 'iso', time) : 'null'
const formatDate = value => value.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

let playground = null
let playgroundValue = new Date(2026, 6, 14, 9, 30)
const playgroundHost = byId('playground-picker')
function mountPlayground() {
  if (playground) playgroundValue = playground.value
  playground?.destroy()
  playground = new DatePicker(playgroundHost, {
    value: playgroundValue,
    enableTime: byId('opt-time').checked,
    inline: byId('opt-inline').checked,
    visibleRows: Number(selections['opt-rows']),
    clearable: byId('opt-clear').checked,
    showNow: byId('opt-now').checked,
    loop: byId('opt-loop').checked,
    monthDisplay: selections['opt-month-display'],
    minuteStep: Number(selections['opt-step']),
    ariaLabel: 'Playground date picker',
    onChange(value) {
      playgroundValue = value
      byId('playground-value').textContent = formatOutput(value, byId('opt-time').checked)
    },
  })
  playgroundValue = playground.value
  byId('playground-value').textContent = formatOutput(playgroundValue, byId('opt-time').checked)
}
mountPlayground()
for (const id of ['opt-time','opt-clear','opt-now','opt-loop','opt-inline']) byId(id).addEventListener('change', mountPlayground)

mountSetting('opt-month-display', 'Month labels', [['long','Names'],['short','Short names'],['numeric','Numbers'],['2-digit','Two digits']], mountPlayground)
mountSetting('opt-step', 'Minute step', ['1','5','10','15','30'].map(value => [value, value + ' min']), mountPlayground)
mountSetting('opt-rows', 'Visible rows', ['3','5','7'].map(value => [value,value]), mountPlayground)

const rangeHost = byId('bounded-wheel-picker')
const min = new Date()
min.setHours(0, 0, 0, 0)
min.setDate(1)
const max = new Date(min)
max.setMonth(max.getMonth() + 1, 0)
const rangeValue = new Date(max)
new DatePicker(rangeHost, {
  value: rangeValue,
  minDate: min,
  maxDate: max,
  loop: true,
  clearable: true,
  ariaLabel: 'Cyclic bounded date picker',
  onChange(value) { byId('bounded-wheel-value').textContent = formatOutput(value) },
})
byId('bounded-wheel-value').textContent = formatOutput(rangeValue)
byId('bounded-wheel-bounds').textContent = `${formatDate(min)} ↔ ${formatDate(max)}`

// Every example below uses the library itself; Palm UI supplies the page's
// shared controls, typography, surfaces and theme through CSS tokens.
const time = new TimePicker(byId('time-demo'), {
  inline: true, value: '09:30', minuteStep: 15, minTime: '09:00', maxTime: '18:00',
  onChange(value) { byId('time-result').textContent = value ?? 'null' },
})
byId('time-result').textContent = time.value ?? 'null'

const month = createPeriodPicker(byId('month-demo'), {
  precision: 'month', view: 'calendar', value: '2026-07',
  onChange(value) { byId('month-result').textContent = value ?? 'null' },
})
byId('month-result').textContent = month.value ?? 'null'

const year = createPeriodPicker(byId('year-demo'), {
  precision: 'year', view: 'wheel', min: '2000', max: '2050', value: '2026',
  onChange(value) { byId('year-result').textContent = value ?? 'null' },
})
byId('year-result').textContent = year.value ?? 'null'

createDatePickerInput(byId('date-input-demo'), {
  label: 'Date and time', name: 'datetime', format: 'iso', value: new Date(2026, 6, 14, 9, 30),
  options: { enableTime: true, minuteStep: 15, clearable: true },
})
createDatePickerInput(byId('time-input-demo'), {
  view: 'time', label: 'Time', name: 'time', value: '09:30',
  options: { minuteStep: 15, minTime: '09:00', maxTime: '18:00' },
})
createDatePickerInput(byId('range-input-demo'), {
  view: 'calendar', label: 'Date range', name: 'range', format: 'iso',
  options: { mode: 'range', months: 2, monthYearNavigation: true },
})
createDatePickerInput(byId('period-input-demo'), {
  view: 'period', label: 'Month', name: 'period', value: '2026-07', options: { precision: 'month' },
})
byId('example-form').addEventListener('submit', event => {
  event.preventDefault()
  if (!event.target.checkValidity()) return
  byId('form-result').textContent = JSON.stringify(Object.fromEntries(new FormData(event.target)), null, 2)
})
byId('example-form').addEventListener('reset', event => {
  // Native input reset and the picker model restoration finish after dispatch.
  setTimeout(() => { if (!event.defaultPrevented) byId('form-result').textContent = '{}' }, 0)
})

for (const control of document.querySelectorAll('[data-copy]')) {
  control.addEventListener('click', async () => {
    const source = byId(control.dataset.copy)
    try {
      await navigator.clipboard.writeText(source.textContent)
      byId('copy-status').textContent = 'Code copied.'
      control.textContent = 'Copied'
    } catch {
      const selection = document.getSelection()
      const range = document.createRange()
      range.selectNodeContents(source)
      selection?.removeAllRanges()
      selection?.addRange(range)
      byId('copy-status').textContent = 'Code selected. Use your system copy command.'
    }
  })
}
document.body.dataset.demoReady = 'true'
