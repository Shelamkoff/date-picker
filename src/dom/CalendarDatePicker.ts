import { nextGeneratedId } from './generated-id.js'
import { shouldIgnoreKey } from './keyboard.js'
import { listenShadowAncestorScroll, listenTreeEvent } from './tree-event.js'
import { captureFocusOwner, observeRetiringFocus } from './focus-ownership.js'
import {
  CalendarSelectionController,
  civilDayNumber,
  civilDayParts,
  civilWeekday,
  shiftCalendarMonth,
  type CalendarSelectionMode,
  type CalendarSelectionValue,
  type CalendarRange,
  type CalendarChangeReason,
  type CalendarSelectionOptions,
  type CalendarMonth,
  type CalendarDay,
} from '../core/calendar-selection.js'
import { cloneDate, dayInterval, isValidDate } from '../core/calendar.js'
import { createMonthFormatter, createNumberFormatter, formatDatePickerValue } from '../core/format.js'
import { observePopoverAnchor, resolvePopoverVerticalPlacement } from './PopoverPlacement.js'
import { PeriodPicker, type PeriodPickerOptions } from './PeriodPicker.js'
import { suppressPeriodEvent, type InternalPeriodEvents } from './change-event.js'

export interface CalendarDatePickerOptions extends CalendarSelectionOptions {
  readonly value?: CalendarSelectionValue
  readonly locale?: string
  readonly inline?: boolean
  readonly disabled?: boolean
  readonly readOnly?: boolean
  readonly clearable?: boolean
  readonly showToday?: boolean
  readonly showOutsideDays?: boolean
  readonly showWeekNumbers?: boolean
  readonly months?: 1 | 2
  readonly closeOnSelect?: boolean
  readonly placeholder?: string
  readonly pickerLabel?: string
  readonly clearLabel?: string
  readonly todayLabel?: string
  readonly previousMonthLabel?: string
  readonly nextMonthLabel?: string
  readonly monthYearNavigation?: boolean
  readonly monthLabel?: string
  readonly yearLabel?: string
  readonly backToCalendarLabel?: string
  readonly previousYearLabel?: string
  readonly nextYearLabel?: string
  readonly previousYearsLabel?: string
  readonly nextYearsLabel?: string
  readonly formatValue?: ((value: CalendarSelectionValue, mode: CalendarSelectionMode) => string) | null
  readonly onChange?: ((value: CalendarSelectionValue, reason: CalendarChangeReason) => void) | null
}

interface ViewOptions {
  readonly locale: string
  readonly inline: boolean
  readonly disabled: boolean
  readonly readOnly: boolean
  readonly clearable: boolean
  readonly showToday: boolean
  readonly showOutsideDays: boolean
  readonly showWeekNumbers: boolean
  readonly months: 1 | 2
  readonly closeOnSelect: boolean | null
  readonly placeholder: string
  readonly pickerLabel: string
  readonly clearLabel: string
  readonly todayLabel: string
  readonly previousMonthLabel: string
  readonly nextMonthLabel: string
  readonly monthYearNavigation: boolean
  readonly monthLabel: string
  readonly yearLabel: string
  readonly backToCalendarLabel: string
  readonly previousYearLabel: string
  readonly nextYearLabel: string
  readonly previousYearsLabel: string
  readonly nextYearsLabel: string
  readonly formatValue: ((value: CalendarSelectionValue, mode: CalendarSelectionMode) => string) | null
  readonly onChange: ((value: CalendarSelectionValue, reason: CalendarChangeReason) => void) | null
}

interface PreparedRender {
  readonly open: boolean
  readonly value: CalendarSelectionValue
  readonly formatted: string
  readonly todayDisabled: boolean
  readonly month: CalendarMonth | null
  readonly nextMonth: CalendarMonth | null
}

interface PeriodNavigation {
  picker: PeriodPicker
  year: number
  month: number
  view: ViewOptions
  constraints: CalendarSelectionOptions
}

interface CalendarLabels {
  readonly full: readonly string[]
  readonly compact: readonly string[]
  readonly date: (value: Date) => string
}

// Reuse immutable label data per widget. No global, unbounded locale cache.
// Date labels format the snapshot's civil components in UTC: they never
// reinterpret its Date through a formatter's stale default time zone.
function createCalendarLabels(locale: string): CalendarLabels {
  const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
  const narrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' })
  const weekdays = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2023, 0, index + 1)))
  const full = weekdays.map(date => short.format(date))
  const narrowLabels = weekdays.map(date => narrow.format(date))
  // Even a unique two-code-point abbreviation can split a written character.
  // Prefer complete graphemes, or native narrow/full labels on older engines.
  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(locale, { granularity: 'grapheme' }) : null
  const graphemes = segmenter ? full.map(label => Array.from(segmenter.segment(label), item => item.segment)) : null
  const originalTwo = full.map(label => Array.from(label).slice(0, 2).join(''))
  // Retain a two-code-point prefix if it already ends at a grapheme boundary.
  // Otherwise extend just to the end of the intersected written character.
  const twoLetters = graphemes?.map(parts => {
    const first = parts[0] ?? ''
    return Array.from(first).length >= 2 ? first : first + (parts[1] ?? '')
  }) ?? full
  const narrowCount = new Set(narrowLabels).size
  const preserveNarrow = narrowCount === full.length && (!graphemes || narrowCount > new Set(originalTwo).size)
  const compact = preserveNarrow || narrowCount > new Set(twoLetters).size ? narrowLabels : twoLetters
  // Some locales need longer prefixes to distinguish weekdays (e.g. Portuguese
  // quarta and quinta). Extend colliding labels to a complete grapheme boundary.
  const distinct = !graphemes || new Set(compact).size === full.length || new Set(full).size !== full.length
    ? compact
    : distinguishWeekdays(full, graphemes)
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'full', calendar: 'gregory', timeZone: 'UTC' })
  let beforeEra: Intl.DateTimeFormat | undefined
  return {
    full,
    compact: distinct,
    date: value => {
      if (value.getUTCFullYear() > 0) return date.format(value)
      // A Gregorian year-of-era without its era misidentifies astronomical
      // year 0 and earlier. dateStyle cannot be combined with era, so use
      // explicit full-date components only when a BCE day is rendered.
      beforeEra ??= new Intl.DateTimeFormat(locale, {
        calendar: 'gregory', timeZone: 'UTC', weekday: 'long', month: 'long',
        day: 'numeric', year: 'numeric', era: 'short',
      })
      return beforeEra.format(value)
    },
  }
}

function distinguishWeekdays(labels: readonly string[], graphemes: readonly (readonly string[])[]): string[] {
  return graphemes.map((parts, index) => {
    for (let length = 2; length < parts.length; length += 1) {
      const prefix = parts.slice(0, length).join('')
      if (!labels.some((other, otherIndex) => otherIndex !== index && other.startsWith(prefix))) return prefix
    }
    return labels[index]!
  })
}

const SELECTION_OPTION_KEYS = [
  'mode', 'minDate', 'maxDate', 'disabledDate', 'maxSelections', 'minRangeDays',
  'maxRangeDays', 'rangeValidationBudget', 'weekStartsOn', 'fixedWeeks', 'now',
] as const

const CALENDAR_OPTION_KEYS = [
  'value', ...SELECTION_OPTION_KEYS,
  'locale', 'inline', 'disabled', 'readOnly', 'clearable', 'showToday', 'showOutsideDays',
  'showWeekNumbers', 'months', 'closeOnSelect', 'placeholder', 'pickerLabel', 'clearLabel',
  'todayLabel', 'previousMonthLabel', 'nextMonthLabel', 'monthYearNavigation', 'monthLabel',
  'yearLabel', 'backToCalendarLabel', 'previousYearLabel', 'nextYearLabel', 'previousYearsLabel',
  'nextYearsLabel', 'formatValue', 'onChange',
] as const satisfies readonly (keyof CalendarDatePickerOptions)[]

function captureSelectionValue(value: unknown): unknown {
  const copyDate = (date: unknown) => isValidDate(date) ? cloneDate(date) : date
  if (isValidDate(value)) return cloneDate(value)
  if (Array.isArray(value)) return Array.from(value, copyDate)
  if (value && typeof value === 'object' && 'start' in value && 'end' in value) {
    // Capture each date before another accessor can mutate its caller-owned value.
    const start = copyDate(value.start)
    const end = copyDate(value.end)
    return { start, end }
  }
  return value
}

// The live model, prepared render and subsequent updates must use the same
// structural option values. Keep missing keys absent and retain null/undefined.
function captureOptions(options: CalendarDatePickerOptions): CalendarDatePickerOptions {
  const snapshot: CalendarDatePickerOptions = {}
  for (const key of CALENDAR_OPTION_KEYS) {
    if (!(key in options)) continue
    const value = options[key]
    Object.assign(snapshot, {
      [key]: key === 'value' ? captureSelectionValue(value)
        : (key === 'minDate' || key === 'maxDate') && isValidDate(value) ? cloneDate(value) : value,
    })
  }
  return snapshot
}

function mergeSelectionOptions(previous: CalendarSelectionOptions, patch: CalendarSelectionOptions): CalendarSelectionOptions {
  const result: Record<string, unknown> = {}
  for (const key of SELECTION_OPTION_KEYS) {
    const value = patch[key] === undefined ? previous[key] : patch[key]
    if (value === undefined) continue
    result[key] = (key === 'minDate' || key === 'maxDate') && isValidDate(value) ? cloneDate(value) : value
  }
  return result
}

function sameSelection(left: CalendarSelectionValue, right: CalendarSelectionValue, mode: CalendarSelectionMode): boolean {
  const sameDate = (a: Date | null, b: Date | null): boolean => a === null ? b === null : b !== null && a.getTime() === b.getTime()
  if (mode === 'single') return sameDate(left as Date | null, right as Date | null)
  if (mode === 'multiple') {
    const a = left as readonly Date[]
    const b = right as readonly Date[]
    return a.length === b.length && a.every((date, index) => date.getTime() === b[index]?.getTime())
  }
  const a = left as CalendarRange
  const b = right as CalendarRange
  return sameDate(a.start, b.start) && sameDate(a.end, b.end)
}

function resolveView(options: CalendarDatePickerOptions, previous?: ViewOptions): ViewOptions {
  const locale = options.locale ?? previous?.locale ?? 'en-US'
  try { new Intl.DateTimeFormat(locale) }
  catch { throw new RangeError('Invalid locale') }
  const formatValue = options.formatValue === undefined ? previous?.formatValue ?? null : options.formatValue
  const onChange = options.onChange === undefined ? previous?.onChange ?? null : options.onChange
  if (formatValue !== null && typeof formatValue !== 'function') throw new TypeError('formatValue must be a function or null')
  if (onChange !== null && typeof onChange !== 'function') throw new TypeError('onChange must be a function or null')
  return {
    locale,
    inline: options.inline ?? previous?.inline ?? false,
    disabled: options.disabled ?? previous?.disabled ?? false,
    readOnly: options.readOnly ?? previous?.readOnly ?? false,
    clearable: options.clearable ?? previous?.clearable ?? false,
    showToday: options.showToday ?? previous?.showToday ?? true,
    showOutsideDays: options.showOutsideDays ?? previous?.showOutsideDays ?? true,
    showWeekNumbers: options.showWeekNumbers ?? previous?.showWeekNumbers ?? false,
    months: options.months ?? previous?.months ?? 1,
    closeOnSelect: options.closeOnSelect ?? previous?.closeOnSelect ?? null,
    placeholder: options.placeholder ?? previous?.placeholder ?? 'Select date',
    pickerLabel: options.pickerLabel ?? previous?.pickerLabel ?? 'Choose date',
    clearLabel: options.clearLabel ?? previous?.clearLabel ?? 'Clear',
    todayLabel: options.todayLabel ?? previous?.todayLabel ?? 'Today',
    previousMonthLabel: options.previousMonthLabel ?? previous?.previousMonthLabel ?? 'Previous month',
    nextMonthLabel: options.nextMonthLabel ?? previous?.nextMonthLabel ?? 'Next month',
    monthYearNavigation: options.monthYearNavigation ?? previous?.monthYearNavigation ?? false,
    monthLabel: options.monthLabel ?? previous?.monthLabel ?? 'Month',
    yearLabel: options.yearLabel ?? previous?.yearLabel ?? 'Year',
    backToCalendarLabel: options.backToCalendarLabel ?? previous?.backToCalendarLabel ?? 'Back to calendar',
    previousYearLabel: options.previousYearLabel ?? previous?.previousYearLabel ?? 'Previous year',
    nextYearLabel: options.nextYearLabel ?? previous?.nextYearLabel ?? 'Next year',
    previousYearsLabel: options.previousYearsLabel ?? previous?.previousYearsLabel ?? 'Previous years',
    nextYearsLabel: options.nextYearsLabel ?? previous?.nextYearsLabel ?? 'Next years',
    formatValue, onChange,
  }
}

function localeWeekStartsOn(locale: string): number {
  // getWeekInfo() supersedes the legacy weekInfo accessor. Support both because
  // the library still targets browsers and Node runtimes using the old form.
  const info = new Intl.Locale(locale) as Intl.Locale & {
    getWeekInfo?: () => { readonly firstDay?: number }
    readonly weekInfo?: { readonly firstDay?: number }
  }
  const firstDay = (typeof info.getWeekInfo === 'function' ? info.getWeekInfo() : info.weekInfo)?.firstDay
  return typeof firstDay === 'number' && firstDay >= 1 && firstDay <= 7 ? firstDay % 7 : 1
}

function formatDisplay(value: CalendarSelectionValue, mode: CalendarSelectionMode, locale: string): string {
  const format = (date: Date): string => formatDatePickerValue(date, false, locale)
  if (mode === 'single') return value && isValidDate(value) ? format(value) : ''
  if (mode === 'multiple') {
    const selected = value as readonly Date[]
    return selected.length > 3 ? `${selected.length} dates selected` : selected.map(format).join(', ')
  }
  const range = value as CalendarRange
  return range.start ? `${format(range.start)} – ${range.end ? format(range.end) : '…'}` : ''
}

function hasSelection(value: CalendarSelectionValue, mode: CalendarSelectionMode): boolean {
  if (mode === 'single') return value !== null
  if (mode === 'multiple') return (value as readonly Date[]).length > 0
  return (value as CalendarRange).start !== null
}

type FocusCheck = { handle?: ReturnType<typeof setTimeout> }

/** Complete, accessible calendar view. Does not alter the existing wheel-picker API. */
export class CalendarDatePicker {
  readonly host: HTMLElement
  readonly element: HTMLDivElement
  #model: CalendarSelectionController
  #selectionOptions: CalendarSelectionOptions
  #view: ViewOptions
  #document: Document
  #control: HTMLDivElement
  #trigger: HTMLButtonElement
  #valueText: HTMLSpanElement
  #clear: HTMLButtonElement
  #popover: HTMLDivElement
  #header: HTMLDivElement
  #monthTitle: HTMLSpanElement
  #caption: HTMLButtonElement
  #jump: HTMLDivElement
  #periodHost: HTMLDivElement
  #back: HTMLButtonElement
  #period: PeriodNavigation | undefined
  #previous: HTMLButtonElement
  #next: HTMLButtonElement
  #grids: HTMLDivElement
  #grid: HTMLDivElement
  #nextGrid: HTMLDivElement
  #nextTitle: HTMLSpanElement
  #today: HTMLButtonElement
  #footerClear: HTMLButtonElement
  #footer: HTMLDivElement
  #open = false
  #openGeneration = 0
  #destroyed = false
  #focusedDay: number | null = null
  #hoverDate: Date | null = null
  #labels: { locale: string; value: CalendarLabels } | undefined
  #positionFrame: number | null = null
  #resizeObserver: ResizeObserver | undefined
  #releaseAnchorResize: (() => void) | undefined
  readonly #unavailableOutsideDays = new WeakSet<HTMLButtonElement>()
  #listening = false
  #releasePointerDown: (() => void) | null = null
  #releaseShadowScroll: (() => void) | null = null
  #replacingGrid = false
  #internalPointerId: number | null = null
  #deferredPointerFocus = false
  #focusCheck: FocusCheck | undefined
  #id: string
  #explicitWeekStart: boolean
  #mutationRevision = 0
  #lastRender: PreparedRender | undefined
  static readonly #idKey = Symbol.for('@shelamkoff/date-picker/calendar-instance-id')

  constructor(host: HTMLElement, options: CalendarDatePickerOptions = {}) {
    const document = host?.ownerDocument
    if (!document || typeof host.append !== 'function') throw new TypeError('CalendarDatePicker requires an HTMLElement host')
    this.host = host
    this.#document = document
    options = captureOptions(options)
    this.#view = resolveView(options)
    this.#explicitWeekStart = options.weekStartsOn !== undefined
    this.#selectionOptions = mergeSelectionOptions({}, {
      ...options, weekStartsOn: options.weekStartsOn ?? localeWeekStartsOn(this.#view.locale),
    })
    this.#model = new CalendarSelectionController(this.#selectionOptions, options.value)
    const nextId = nextGeneratedId(host, CalendarDatePicker.#idKey, id => ({ ids: [`sdp-calendar-${id}`, `sdp-calendar-${id}-period`] }))
    this.#id = `sdp-calendar-${nextId}`

    const create = <T extends keyof HTMLElementTagNameMap>(tag: T, className: string): HTMLElementTagNameMap[T] => {
      const element = document.createElement(tag)
      element.className = className
      return element
    }
    const button = (className: string, label: string): HTMLButtonElement => {
      const element = create('button', className)
      element.type = 'button'
      element.textContent = label
      return element
    }
    const root = create('div', 'sdp-datepicker sdp-datepicker--calendar')
    this.element = root
    root.addEventListener('keydown', this.#onRootKeydown, true)
    root.addEventListener('focusout', this.#onFocusOut)
    root.addEventListener('focusin', this.#onFocusIn)

    this.#control = create('div', 'sdp-datepicker__control')
    this.#trigger = button('sdp-datepicker__trigger', '')
    this.#trigger.setAttribute('aria-haspopup', 'dialog')
    this.#trigger.setAttribute('aria-controls', this.#id)
    this.#trigger.addEventListener('click', this.#onTriggerClick)
    this.#valueText = create('span', 'sdp-datepicker__value')
    this.#trigger.append(this.#valueText)
    this.#clear = button('sdp-datepicker__clear', '×')
    this.#clear.addEventListener('click', this.#onClearClick)
    this.#control.append(this.#trigger, this.#clear)
    root.append(this.#control)

    this.#popover = create('div', 'sdp-datepicker__popover sdp-datepicker__calendar-popover')
    this.#popover.id = this.#id
    this.#popover.setAttribute('role', 'dialog')
    this.#popover.setAttribute('aria-modal', 'false')
    root.append(this.#popover)

    this.#header = create('div', 'sdp-calendar__header')
    this.#previous = button('sdp-calendar__nav sdp-calendar__nav--previous', '')
    this.#monthTitle = create('span', 'sdp-calendar__title')
    this.#monthTitle.setAttribute('aria-live', 'polite')
    this.#monthTitle.setAttribute('aria-atomic', 'true')
    this.#next = button('sdp-calendar__nav sdp-calendar__nav--next', '')
    this.#previous.addEventListener('click', this.#onPreviousClick)
    this.#next.addEventListener('click', this.#onNextClick)
    this.#caption = button('sdp-calendar__caption', '')
    this.#caption.setAttribute('aria-controls', `${this.#id}-period`)
    this.#caption.setAttribute('aria-expanded', 'false')
    this.#caption.addEventListener('click', this.#openPeriod)
    this.#nextTitle = create('span', 'sdp-calendar__title sdp-calendar__title--next')
    this.#header.append(this.#previous, this.#monthTitle, this.#caption, this.#nextTitle, this.#next)
    this.#popover.append(this.#header)

    this.#grids = create('div', 'sdp-calendar__grids')
    this.#grid = create('div', 'sdp-calendar__grid')
    this.#nextGrid = create('div', 'sdp-calendar__grid sdp-calendar__grid--next')
    for (const grid of [this.#grid, this.#nextGrid]) {
      grid.setAttribute('role', 'grid')
      grid.setAttribute('aria-multiselectable', String(this.mode !== 'single'))
      grid.tabIndex = -1
    }
    this.#grids.addEventListener('click', this.#onGridClick)
    this.#grids.addEventListener('keydown', this.#onGridKeydown)
    this.#grids.addEventListener('pointerover', this.#onGridPointerOver)
    this.#grids.addEventListener('pointerleave', this.#onGridPointerLeave)
    this.#grids.addEventListener('focusin', this.#onGridFocusIn)
    this.#grids.addEventListener('focusout', this.#onGridFocusOut)
    this.#grids.append(this.#grid, this.#nextGrid)
    this.#popover.append(this.#grids)

    this.#jump = create('div', 'sdp-calendar__jump')
    this.#jump.id = `${this.#id}-period`
    this.#jump.hidden = true
    this.#periodHost = create('div', 'sdp-calendar__period')
    this.#back = button('sdp-calendar__action sdp-calendar__back', '')
    this.#back.addEventListener('click', this.#backToCalendar)
    this.#jump.append(this.#periodHost, this.#back)
    this.#popover.append(this.#jump)

    const footer = create('div', 'sdp-calendar__footer')
    this.#footer = footer
    this.#today = button('sdp-calendar__action', this.#view.todayLabel)
    this.#footerClear = button('sdp-calendar__action', this.#view.clearLabel)
    this.#today.addEventListener('click', this.#onTodayClick)
    this.#footerClear.addEventListener('click', this.#onClearClick)
    footer.append(this.#today, this.#footerClear)
    this.#popover.append(footer)
    // Render and validate before mounting into user-owned DOM. If an option
    // callback throws during the first calendar grid render, construction must
    // not leave an orphaned, partially initialized picker in the host.
    this.#render()
    host.append(root)
    this.#repairRovingFocus()
    const Observer = document.defaultView?.ResizeObserver
    if (Observer) {
      this.#resizeObserver = new Observer(() => this.#repairRovingFocus())
      this.#resizeObserver.observe(this.#popover)
    }
  }

  get mode(): CalendarSelectionMode { return this.#model.mode }
  get value(): CalendarSelectionValue { return this.#model.value }
  set value(value: CalendarSelectionValue) { this.setValue(value) }
  get isOpen(): boolean { return !this.#destroyed && (this.#view.inline || this.#open) }
  get snapshot(): CalendarMonth { return this.#model.getMonth() }

  setValue(value: CalendarSelectionValue): void {
    this.#assertAlive()
    this.#mutate(revision => {
      const previous = this.#model.value
      let prepared: PreparedRender | undefined
      if (this.#hasRenderCallbacks()) {
        const candidate = this.#prepareModel(this.#selectionOptions, { value })
        // A no-op replacement preserves both the viewed month and the pending
        // range preview. Validation still happens before reusing the model.
        const next = sameSelection(previous, candidate.value, this.mode) ? this.#model : candidate
        prepared = this.#prepareRender(next)
        if (this.#destroyed || revision !== this.#mutationRevision) return
        this.#model = next
      }
      else this.#model.setValue(value)
      if (this.#destroyed || revision !== this.#mutationRevision) return
      if (!sameSelection(previous, this.#model.value, this.mode)) this.#hoverDate = null
      this.#focusedDay = null
      this.#render(prepared, revision)
    })
  }

  update(options: Partial<CalendarDatePickerOptions>): void {
    this.#assertAlive()
    this.#mutate(revision => {
      options = captureOptions(options)
      if (this.#destroyed || revision !== this.#mutationRevision) return
      const nextView = resolveView(options, this.#view)
      if (nextView.inline !== this.#view.inline) throw new RangeError('inline cannot be changed after construction')
      const selectionOptions: CalendarSelectionOptions = { ...options,
        ...(options.locale !== undefined && options.weekStartsOn === undefined && !this.#explicitWeekStart
          ? { weekStartsOn: localeWeekStartsOn(nextView.locale) } : {}),
      }
      const nextSelectionOptions = mergeSelectionOptions(this.#selectionOptions, selectionOptions)
      const state = Object.prototype.hasOwnProperty.call(options, 'value') && options.value !== undefined
        ? { value: options.value } : undefined
      let prepared: PreparedRender | undefined
      if (this.#hasRenderCallbacks(nextView, nextSelectionOptions)) {
        const candidate = this.#prepareModel(nextSelectionOptions, state)
        prepared = this.#prepareRender(candidate, nextView, nextView.inline || (this.#open && !nextView.disabled))
        if (this.#destroyed || revision !== this.#mutationRevision) return
        this.#model = candidate
      }
      else this.#model.update(selectionOptions, state)
      if (this.#destroyed || revision !== this.#mutationRevision) return
      this.#selectionOptions = nextSelectionOptions
      this.#hoverDate = null
      if (options.weekStartsOn !== undefined) this.#explicitWeekStart = true
      this.#view = nextView
      if (nextView.disabled && this.#open) {
        this.#open = false
        this.#clearHover()
        this.#detachListeners()
        this.#popover.style.removeProperty('max-height')
      }
      this.#render(prepared, revision)
    })
  }

  open(): void {
    this.#assertAlive()
    if (this.#view.disabled || this.#view.inline || this.#open) return
    const stillOwnsFocus = captureFocusOwner(this.element)
    this.#mutate(revision => {
      this.#clearFocusCheck()
      if (this.#destroyed || revision !== this.#mutationRevision) return
      this.#open = true
      const generation = ++this.#openGeneration
      this.#focusedDay = null
      try {
        if (!this.#render(undefined, revision)) return
        if (this.#destroyed || !this.#open) return
        this.#attachListeners()
        this.#queuePosition()
      }
      catch (error) {
        // The first grid render invokes user-provided callbacks. A failure
        // must never leave an open-looking dialog without working listeners.
        if (!this.#destroyed && revision === this.#mutationRevision) {
          this.#open = false
          this.#detachListeners()
          this.#popover.hidden = true
          this.#trigger.setAttribute('aria-expanded', 'false')
        }
        throw error
      }
      queueMicrotask(() => {
        if (!this.#destroyed && this.#open && generation === this.#openGeneration && stillOwnsFocus()) this.#focusInitial()
      })
    })
  }
  close(): void {
    if (this.#destroyed || this.#view.inline || !this.#open) return
    this.#mutate(revision => {
      this.#open = false
      this.#clearHover()
      this.#detachListeners()
      this.#popover.style.removeProperty('max-height')
      this.#render(this.#lastRender ? { ...this.#lastRender, open: false, month: null } : undefined, revision)
    })
  }
  toggle(): void { this.isOpen ? this.close() : this.open() }
  focus(): void {
    this.#assertAlive()
    if (this.#view.inline && this.#period) this.#period.picker.focus()
    else (this.#view.inline ? this.#calendarFocusTarget() : this.#trigger).focus()
  }
  navigate(months: number): boolean {
    this.#assertAlive()
    if (this.#view.disabled) return false
    return this.#applyModelAction(model => model.navigate(months), { focusedDay: null })
  }
  clear(): void {
    this.#assertAlive()
    if (this.#view.disabled || this.#view.readOnly || !hasSelection(this.#model.value, this.mode)) return
    const active = this.#activeElement()
    const restoreFocus = active === this.#clear || active === this.#footerClear
    if (!this.#applyModelAction(model => { model.clear(); return true }, { clearHover: true })) return
    this.#publishChange('clear')
    if (restoreFocus && !this.#destroyed && !this.#view.disabled) {
      const focused = this.#activeElement()
      if (!focused || focused === active || focused === this.#document.body || focused === this.#document.documentElement) {
        ;(this.isOpen ? this.#calendarFocusTarget() : this.#trigger).focus()
      }
    }
  }
  selectToday(): void {
    this.#assertAlive()
    if (this.#view.disabled || this.#view.readOnly) return
    if (!this.#applyModelAction(model => model.selectToday(), { clearHover: true })) return
    const generation = this.#openGeneration
    this.#publishChange('today')
    this.#closeAfterSelection(generation)
  }
  destroy(): void {
    if (this.#destroyed) return
    this.#mutationRevision += 1
    this.#destroyed = true
    this.#open = false
    this.#resizeObserver?.disconnect()
    this.#resizeObserver = undefined
    this.#detachListeners()
    this.element.removeEventListener('keydown', this.#onRootKeydown, true)
    this.element.removeEventListener('focusout', this.#onFocusOut)
    this.element.removeEventListener('focusin', this.#onFocusIn)
    this.#trigger.removeEventListener('click', this.#onTriggerClick)
    this.#clear.removeEventListener('click', this.#onClearClick)
    this.#previous.removeEventListener('click', this.#onPreviousClick)
    this.#next.removeEventListener('click', this.#onNextClick)
    this.#caption.removeEventListener('click', this.#openPeriod)
    this.#back.removeEventListener('click', this.#backToCalendar)
    this.#period?.picker.destroy()
    this.#today.removeEventListener('click', this.#onTodayClick)
    this.#footerClear.removeEventListener('click', this.#onClearClick)
    this.#grids.removeEventListener('click', this.#onGridClick)
    this.#grids.removeEventListener('keydown', this.#onGridKeydown)
    this.#grids.removeEventListener('pointerover', this.#onGridPointerOver)
    this.#grids.removeEventListener('pointerleave', this.#onGridPointerLeave)
    this.#grids.removeEventListener('focusin', this.#onGridFocusIn)
    this.#grids.removeEventListener('focusout', this.#onGridFocusOut)
    this.element.remove()
  }

  #assertAlive(): void { if (this.#destroyed) throw new Error('CalendarDatePicker has been destroyed') }
  #publishChange(reason: CalendarChangeReason): void {
    // Both notification channels describe the same completed action. Keep a
    // separate copy for the DOM event because onChange may edit its argument
    // or synchronously replace the widget's value.
    const value = this.#model.value
    const eventValue = this.#model.value
    const mode = this.mode
    this.#view.onChange?.(value, reason)
    const EventConstructor = this.#document.defaultView?.CustomEvent ?? globalThis.CustomEvent
    if (EventConstructor) {
      this.host.dispatchEvent(new EventConstructor('date-picker-change', {
        bubbles: true, composed: true,
        detail: { value: eventValue, reason, mode },
      }))
    }
  }
  #closeAfterSelection(generation: number): void {
    // Change callbacks and DOM event subscribers may close and open a new
    // popup. Automatic dismissal belongs only to the selection's lifetime.
    if (this.#destroyed || !this.#open || this.#openGeneration !== generation) return
    const shouldClose = this.#view.closeOnSelect ?? (this.mode !== 'multiple')
    if (shouldClose && !this.#model.isRangePending && !this.#view.inline) {
      const active = this.#activeElement()
      const restoreFocus = active !== null && this.element.contains(active)
      this.close()
      // Integrations often focus the next form field in their change callback.
      // Restore the trigger only while focus still belongs to this widget.
      if (restoreFocus && !this.#destroyed && !this.#open && this.#openGeneration === generation && !this.#view.disabled) this.#trigger.focus()
    }
  }

  #onTriggerClick = (): void => this.toggle()
  #onClearClick = (event: MouseEvent): void => { if (!event.defaultPrevented) this.clear() }
  #onPreviousClick = (): void => { this.navigate(-1) }
  #onNextClick = (): void => { this.navigate(1) }
  #periodOptions(year: number, month: number): PeriodPickerOptions {
    const { minDate, maxDate } = this.#selectionOptions
    const periodText = (y: number, m: number) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`
    return {
      value: periodText(year, month),
      min: minDate && minDate.getFullYear() >= 1 ? periodText(minDate.getFullYear(), minDate.getMonth() + 1) : null,
      max: maxDate && maxDate.getFullYear() <= 9999 ? periodText(maxDate.getFullYear(), maxDate.getMonth() + 1) : null,
      locale: this.#view.locale,
      pickerLabel: `${this.#view.monthLabel} / ${this.#view.yearLabel}`,
      previousLabel: this.#view.previousYearsLabel, nextLabel: this.#view.nextYearsLabel,
      previousYearLabel: this.#view.previousYearLabel, nextYearLabel: this.#view.nextYearLabel,
    }
  }

  #openPeriod = (): void => {
    if (this.#destroyed || this.#view.disabled || this.#period || this.#caption.hidden) return
    const { year, month } = this.#model
    const settings: PeriodPickerOptions & InternalPeriodEvents = {
      ...this.#periodOptions(year, month),
      [suppressPeriodEvent]: true,
      onSelect: value => {
        const selectedYear = Number(value.slice(0, 4))
        const selectedMonth = Number(value.slice(5))
        this.#closePeriod()
        this.navigate((selectedYear - this.#model.year) * 12 + selectedMonth - this.#model.month)
        if (!this.#destroyed) this.#calendarFocusTarget().focus()
      },
    }
    const picker = new PeriodPicker(this.#periodHost, settings)
    this.#period = { picker, year, month, view: this.#view, constraints: this.#selectionOptions }
    this.#back.textContent = this.#view.backToCalendarLabel
    this.#setPeriodVisibility(true)
    picker.focus()
    this.#queuePosition()
  }

  #syncPeriod({ year, month }: CalendarMonth): void {
    const period = this.#period
    if (!period) return
    if (year < 1 || year > 9999) {
      const restoreFocus = this.#jump.contains(this.#activeElement())
      this.#closePeriod()
      if (restoreFocus) this.#calendarFocusTarget().focus()
      return
    }
    if (period.year === year && period.month === month && period.view === this.#view && period.constraints === this.#selectionOptions) return
    Object.assign(period, { year, month, view: this.#view, constraints: this.#selectionOptions })
    this.#back.textContent = this.#view.backToCalendarLabel
    period.picker.update(this.#periodOptions(year, month))
  }

  #setPeriodVisibility(visible: boolean): void {
    this.#header.hidden = visible
    this.#grids.hidden = visible
    this.#footer.hidden = visible || (!this.#view.showToday && !this.#view.clearable)
    this.#caption.setAttribute('aria-expanded', String(visible))
    this.#jump.hidden = !visible
  }

  #closePeriod(): void {
    const period = this.#period
    // A native blur during retirement can initiate a newer mutation. Remove
    // ownership and expose the calendar before releasing the old subtree.
    this.#period = undefined
    this.#setPeriodVisibility(false)
    period?.picker.destroy()
  }

  #backToCalendar = (): void => {
    this.#closePeriod()
    this.#caption.focus()
    this.#queuePosition()
  }
  #onTodayClick = (event: MouseEvent): void => { if (!event.defaultPrevented) this.selectToday() }

  #onGridClick = (event: MouseEvent): void => {
    if (event.defaultPrevented || this.#destroyed || this.#view.disabled || this.#view.readOnly) return
    const button = this.#dayButton(event.target)
    if (!button || button.disabled) return
    const day = Number(button.dataset.dayOrdinal)
    const selected = civilOrdinalToDate(day)
    if (!selected || !this.#applyModelAction(model => {
      const { year, month } = model
      if (!model.select(selected)) return false
      if (this.#nextGrid.getClientRects().length && !button.classList.contains('is-outside')) model.setMonth(year, month)
      return true
    }, { focusedDay: day, clearHover: true })) return
    const generation = this.#openGeneration
    this.#publishChange('select')
    this.#closeAfterSelection(generation)
  }
  #dayButton(target: EventTarget | null): HTMLButtonElement | null {
    if (!target || typeof target !== 'object' || !('closest' in target)) return null
    const button = (target as Element).closest<HTMLButtonElement>('[data-day-ordinal]')
    return button && this.#grids.contains(button) ? button : null
  }
  #onGridPointerOver = (event: PointerEvent): void => {
    if (this.#destroyed || this.#view.disabled || this.#view.readOnly || !this.#model.isRangePending) return
    const button = this.#dayButton(event.target)
    if (!button || button.disabled) {
      this.#onGridPointerLeave()
      return
    }
    const ordinal = Number(button.dataset.dayOrdinal)
    const date = civilOrdinalToDate(ordinal)
    if (date) this.#refreshRangePreview(date)
  }
  #onGridPointerLeave = (): void => {
    if (!this.#model.isRangePending || !this.#hoverDate) return
    this.#refreshRangePreview(null)
  }
  // Update only visual state while hovering. Replacing the DOM grid during
  // pointerover would discard the click target before pointerup.
  #refreshRangePreview(date: Date | null): void {
    // Both visible months must be readable before committing a new preview.
    const revision = this.#mutationRevision
    const model = this.#selectionOptions.disabledDate || this.#selectionOptions.now ? this.#copyModel(false) : this.#model
    model.hover(date)
    const months = [model.getMonth()]
    if (this.#view.months === 2 && model.canNavigate(1)) months.push(model.getMonth(1))
    if (this.#destroyed || revision !== this.#mutationRevision) return
    this.#model = model
    // A hovered cell can be reachable while the intervening range is not.
    // Remember only a preview the model accepted when staging later actions.
    this.#hoverDate = date && months.some(month => month.days.some(day => day.preview)) ? cloneDate(date) : null
    for (const [index, month] of months.entries()) {
      const grid = index === 0 ? this.#grid : this.#nextGrid
      for (const day of month.days) {
        const ordinal = civilDayNumber(day.year, day.month, day.day)
        const button = grid.querySelector(`[data-day-ordinal="${ordinal}"]`)
        if (!button) continue
        button.classList.toggle('is-in-range', day.inRange)
        button.classList.toggle('is-preview', day.preview)
      }
    }
  }
  #onGridFocusIn = (event: FocusEvent): void => {
    const button = this.#dayButton(event.target)
    if (button) {
      this.#focusedDay = Number(button.dataset.dayOrdinal)
      for (const sibling of this.#grids.querySelectorAll<HTMLButtonElement>('[data-day-ordinal]')) {
        sibling.tabIndex = sibling === button ? 0 : -1
      }
      if (!this.#view.readOnly && !this.#view.disabled && this.#model.isRangePending) {
        this.#refreshRangePreview(civilOrdinalToDate(this.#focusedDay))
      }
    }
  }
  #onGridFocusOut = (event: FocusEvent): void => {
    if (this.#replacingGrid) return
    const button = this.#dayButton(event.target)
    if (button && this.#nextGrid.contains(button) && !this.#nextGrid.getClientRects().length
      && (!event.relatedTarget || event.relatedTarget === this.#document.body)) {
      queueMicrotask(() => {
        const active = this.#activeElement()
        if (!active || active === this.#document.body || active === this.#document.documentElement || this.#nextGrid.contains(active)) this.#repairRovingFocus(true)
      })
    }
    if (!this.#model.isRangePending) return
    queueMicrotask(() => {
      if (this.#destroyed || !this.#model.isRangePending) return
      const root = this.#grids.getRootNode() as Document | ShadowRoot
      const active = root.activeElement ?? this.#document.activeElement
      if (active && this.#grids.contains(active)) return
      this.#refreshRangePreview(null)
    })
  }
  #onGridKeydown = (event: KeyboardEvent): void => {
    if (shouldIgnoreKey(event)) return
    const button = this.#dayButton(event.target)
    if (!button) return
    const current = Number(button.dataset.dayOrdinal)
    let next: number | null = null
    let direction = 1
    let searchDays = 366
    switch (event.key) {
      case 'ArrowLeft':
        direction = this.#document.defaultView?.getComputedStyle(this.#grid).direction === 'rtl' ? 1 : -1
        next = current + direction
        break
      case 'ArrowRight':
        direction = this.#document.defaultView?.getComputedStyle(this.#grid).direction === 'rtl' ? -1 : 1
        next = current + direction
        break
      case 'ArrowUp': next = current - 7; direction = -1; break
      case 'ArrowDown': next = current + 7; break
      case 'Home':
      case 'End': {
        const firstDay = current - ((civilWeekday(current) - this.#model.weekStartsOn + 7) % 7)
        const home = event.key === 'Home'
        next = home ? firstDay : firstDay + 6
        direction = home ? 1 : -1
        searchDays = 7
        break
      }
      case 'PageUp': {
        const { year, month, day } = civilDayParts(current)
        const shifted = shiftCalendarMonth(year, month, event.shiftKey ? -12 : -1)
        next = civilDayNumber(shifted.year, shifted.month, Math.min(day, daysInMonthSafe(shifted.year, shifted.month)))
        direction = -1
        break
      }
      case 'PageDown': {
        const { year, month, day } = civilDayParts(current)
        const shifted = shiftCalendarMonth(year, month, event.shiftKey ? 12 : 1)
        next = civilDayNumber(shifted.year, shifted.month, Math.min(day, daysInMonthSafe(shifted.year, shifted.month)))
        break
      }
      case 'Enter':
      case ' ': event.preventDefault(); button.click(); return
      default: return
    }
    event.preventDefault()
    if (next !== null) this.#focusNearest(next, direction, searchDays)
  }
  #onRootKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || shouldIgnoreKey(event) || (!this.#period && !this.#open)) return
    event.stopPropagation()
    event.preventDefault()
    if (this.#period) {
      if (!this.#period.picker.backToMonths()) this.#backToCalendar()
      return
    }
    this.close()
    this.#trigger.focus()
  }
  #clearFocusCheck(): void {
    const pending = this.#focusCheck
    this.#focusCheck = undefined
    if (pending?.handle !== undefined) clearTimeout(pending.handle)
  }
  #onFocusIn = (): void => this.#clearFocusCheck()

  #onFocusOut = (): void => this.#queueFocusCheck()

  #queueFocusCheck(checkDocument = false, claimedOnly = false): void {
    if (!this.#open || this.#replacingGrid) return
    if (this.#internalPointerId !== null) {
      this.#deferredPointerFocus = true
      return
    }
    const previous = this.#focusCheck
    const pending: FocusCheck = {}
    this.#focusCheck = pending
    try {
      if (previous?.handle !== undefined) clearTimeout(previous.handle)
      if (this.#focusCheck !== pending || !this.#open || this.#destroyed) return
      // Native Tab can run microtasks between focusout and focusin, while
      // activeElement still points at the body. Wait for the complete transfer.
      const handle = setTimeout(() => {
        if (this.#focusCheck !== pending) return
        this.#focusCheck = undefined
        if (!this.#open || this.#destroyed || this.#replacingGrid || this.#internalPointerId !== null) return
        const focus = this.#activeElement()
        const unclaimed = !focus || focus === this.#document.body || focus === this.#document.documentElement
        if ((checkDocument && !this.#document.hasFocus())
          || ((!focus || !this.element.contains(focus)) && (!claimedOnly || !unclaimed))) this.close()
      }, 0)
      if (this.#focusCheck === pending) pending.handle = handle
      else clearTimeout(handle)
    } catch (error) {
      if (this.#focusCheck === pending) this.#focusCheck = undefined
      throw error
    }
  }

  #focusNearest(from: number, direction: number, searchDays: number): void {
    this.#mutate(revision => {
      for (let offset = 0; offset < searchDays; offset += 1) {
        const index = from + offset * direction
        const { year, month } = civilDayParts(index)
        const date = civilOrdinalToDate(index)
        if (!date || !this.#model.isSelectable(date)) continue
        if (this.#destroyed || revision !== this.#mutationRevision) return
        const visible = this.#dayByOrdinal(index)
        if (visible && !visible.disabled && !visible.classList.contains('is-outside')) {
          visible.focus()
          return
        }
        const rendered = this.#applyModelAction(model =>
          model.setMonth(year, month) || (model.year === year && model.month === month),
        { focusedDay: index })
        if (!rendered) return
        // A cross-month render may have transferred focus to a surviving
        // host control. Only continue keyboard navigation if the grid kept
        // its focus ownership.
        if (this.#document.hasFocus() && this.#dayButton(this.#activeElement())) this.#dayByOrdinal(index)?.focus()
        return
      }
    })
  }
  #dayByOrdinal(ordinal: number): HTMLButtonElement | null {
    const selector = `[data-day-ordinal="${ordinal}"]`
    const first = this.#grid.querySelector<HTMLButtonElement>(selector)
    if (!this.#nextGrid.getClientRects().length) return first
    return this.#nextGrid.querySelector<HTMLButtonElement>(`${selector}:not(.is-outside)`) ?? first
  }
  #visibleDayButtons(): HTMLButtonElement[] {
    return [this.#grid, this.#nextGrid]
      .filter(grid => !grid.hidden && grid.getClientRects().length > 0)
      .flatMap(grid => [...grid.querySelectorAll<HTMLButtonElement>('[data-day-ordinal]:not(:disabled)')])
  }

  #firstFocusableDay(): HTMLButtonElement | null {
    const buttons = this.#visibleDayButtons()
    return buttons.find(button => Number(button.dataset.dayOrdinal) === this.#focusedDay)
      ?? buttons.find(button => !button.classList.contains('is-outside'))
      ?? buttons[0] ?? null
  }

  /** A CSS container query can hide the second month without changing the model. */
  #repairRovingFocus(restoreFocus = false): void {
    if (this.#destroyed || !this.isOpen || this.#period || !this.#grid.getClientRects().length) return
    const active = this.#activeElement()
    const nextVisible = this.#nextGrid.getClientRects().length > 0
    const revision = this.#mutationRevision
    const activeDay = this.#dayButton(active)
    // On expansion, move a focused outside day before disabling it. Some
    // browsers defer native blur until after the resize callback. Focus the
    // same represented day if possible; a host blur listener may redirect it.
    if (this.#view.months === 2 && nextVisible && activeDay
      && this.#grid.contains(activeDay) && activeDay.classList.contains('is-outside') && !activeDay.disabled) {
      const interior = this.#visibleDayButtons().filter(button => !button.classList.contains('is-outside'))
      const target = interior.find(button => button.dataset.dayOrdinal === activeDay.dataset.dayOrdinal)
        ?? interior.find(button => button.classList.contains('is-selected'))
        ?? interior[0] ?? (!this.#previous.disabled ? this.#previous : !this.#next.disabled ? this.#next : this.#grid)
      target.focus({ preventScroll: true })
      if (this.#destroyed || revision !== this.#mutationRevision) return
    }
    if (this.#view.months === 2) {
      for (const button of this.#grid.querySelectorAll<HTMLButtonElement>('.sdp-calendar__day.is-outside')) {
        const disabled = nextVisible || this.#view.disabled || this.#unavailableOutsideDays.has(button)
        if (button.disabled !== disabled) button.disabled = disabled
        if (this.#destroyed || revision !== this.#mutationRevision) return
        if (nextVisible && button.getAttribute('aria-hidden') !== 'true') button.setAttribute('aria-hidden', 'true')
        else if (!nextVisible && button.hasAttribute('aria-hidden')) button.removeAttribute('aria-hidden')
        this.#syncDayCellSelection(button)
      }
    }
    const buttons = this.#visibleDayButtons()
    const focused = this.#activeElement()
    const activeButton = buttons.find(button => button === focused)
    const target = activeButton
      ?? buttons.find(button => Number(button.dataset.dayOrdinal) === this.#focusedDay)
      ?? buttons.find(button => !button.classList.contains('is-outside') && button.classList.contains('is-selected'))
      ?? buttons.find(button => !button.classList.contains('is-outside'))
      ?? buttons[0] ?? null
    for (const button of this.#grids.querySelectorAll<HTMLButtonElement>('[data-day-ordinal]')) button.tabIndex = button === target ? 0 : -1
    this.#focusedDay = target ? Number(target.dataset.dayOrdinal) : null
    const hiddenFocus = active && this.#nextGrid.contains(active) && !this.#nextGrid.getClientRects().length
    if ((restoreFocus || hiddenFocus) && !this.#view.disabled) (target ?? this.#calendarFocusTarget()).focus({ preventScroll: true })
  }
  #activeElement(): Element | null {
    const root = this.element.getRootNode() as Document | ShadowRoot
    return root.activeElement ?? this.#document.activeElement
  }
  #calendarFocusTarget(): HTMLElement {
    return this.#firstFocusableDay()
      ?? (!this.#previous.disabled ? this.#previous : !this.#next.disabled ? this.#next : this.#grid)
  }
  #focusInitial(): void {
    const value = this.#model.value
    let date: Date | null = null
    if (this.mode === 'single' && isValidDate(value)) date = value
    else if (this.mode === 'range') date = (value as CalendarRange).start
    else if (this.mode === 'multiple') date = (value as Date[])[0] ?? null
    const button = date ? this.#dayByOrdinal(civilDayNumber(date.getFullYear(), date.getMonth() + 1, date.getDate())) : null
    ;(button && !button.disabled ? button : this.#calendarFocusTarget()).focus()
  }

  #mutate<T>(action: (revision: number) => T): T {
    const previousRevision = this.#mutationRevision
    const revision = ++this.#mutationRevision
    try { return action(revision) }
    catch (error) {
      // A formatter may catch an invalid nested update. Only a completed
      // nested mutation supersedes the operation that invoked the formatter.
      if (this.#mutationRevision === revision) this.#mutationRevision = previousRevision
      throw error
    }
  }

  #clearHover(): void {
    this.#model.hover(null)
    this.#hoverDate = null
  }

  #hasRenderCallbacks(view = this.#view, options = this.#selectionOptions): boolean {
    return Boolean(view.formatValue || options.now || options.disabledDate)
  }

  #applyModelAction(
    action: (model: CalendarSelectionController) => boolean,
    options: { readonly focusedDay?: number | null; readonly clearHover?: boolean } = {},
  ): boolean {
    const previousRevision = this.#mutationRevision
    return this.#mutate(revision => {
      const model = this.#hasRenderCallbacks() ? this.#copyModel() : this.#model
      if (this.#destroyed || revision !== this.#mutationRevision) return false
      if (!action(model)) {
        if (revision === this.#mutationRevision) this.#mutationRevision = previousRevision
        return false
      }
      const prepared = this.#prepareRender(model)
      if (this.#destroyed || revision !== this.#mutationRevision) return false
      this.#model = model
      if (options.clearHover) this.#hoverDate = null
      if (options.focusedDay !== undefined) this.#focusedDay = options.focusedDay
      return this.#render(prepared, revision)
    })
  }

  #copyModel(retainHover = true): CalendarSelectionController {
    const { now, disabledDate } = this.#selectionOptions
    let copying = true
    // Reconstruct existing state without treating it as an options update.
    // A dynamic predicate must not silently clear a selection on navigation.
    // Capture the original callbacks, so repeated copies never wrap a copy.
    const candidate = new CalendarSelectionController({
      ...this.#selectionOptions,
      now: () => copying ? new Date(0) : now ? now() : new Date(),
      disabledDate: disabledDate ? date => !copying && disabledDate(date) : null,
    }, this.#model.value)
    candidate.setMonth(this.#model.year, this.#model.month)
    if (retainHover && this.#hoverDate) candidate.hover(this.#hoverDate)
    copying = false
    return candidate
  }

  #prepareModel(options: CalendarSelectionOptions, state?: { readonly value: CalendarSelectionValue }): CalendarSelectionController {
    // This widget owns its model. Stage configuration without replaying old
    // option callbacks: update({ disabledDate: null }) must be able to recover
    // from a predicate which has started throwing. User callbacks run only
    // after the candidate has the proposed options and value.
    const candidate = new CalendarSelectionController({ mode: this.mode, now: () => new Date(0),
      rangeValidationBudget: this.#selectionOptions.rangeValidationBudget ?? null }, this.#model.value)
    candidate.setMonth(this.#model.year, this.#model.month)
    candidate.update({ ...options, now: options.now ?? null }, state)
    return candidate
  }

  #prepareRender(model = this.#model, view = this.#view, open = this.isOpen): PreparedRender {
    const value = model.value
    const formatted = view.formatValue?.(model.value, model.mode) ?? formatDisplay(value, model.mode, view.locale)
    const todayDisabled = !view.showToday || view.disabled || view.readOnly || !model.canSelectToday()
    const month = open ? model.getMonth() : null
    const nextMonth = open && view.months === 2 && model.canNavigate(1) ? model.getMonth(1) : null
    return { value, formatted, open, todayDisabled, month, nextMonth }
  }

  #render(prepared?: PreparedRender, revision = this.#mutationRevision): boolean {
    const ready = prepared ?? this.#prepareRender()
    if (this.#destroyed || revision !== this.#mutationRevision) return false
    const { value, formatted, open, todayDisabled, month, nextMonth } = ready
    const navigationFocus = this.#activeElement()
    this.#popover.classList.toggle('sdp-calendar--two-months', Boolean(nextMonth))
    this.#nextGrid.hidden = !nextMonth
    this.#nextTitle.hidden = !nextMonth
    this.element.classList.toggle('is-disabled', this.#view.disabled)
    this.element.classList.toggle('sdp-datepicker--inline', this.#view.inline)
    this.#control.hidden = this.#view.inline
    this.#trigger.disabled = this.#view.disabled
    this.#trigger.setAttribute('aria-expanded', String(open))
    this.#trigger.setAttribute('aria-label', formatted ? `${this.#view.pickerLabel}: ${formatted}` : this.#view.pickerLabel)
    this.#valueText.textContent = formatted || this.#view.placeholder
    this.#valueText.classList.toggle('is-placeholder', !formatted)
    this.#clear.hidden = !(this.#view.clearable && hasSelection(value, this.mode))
    this.#clear.disabled = this.#view.disabled || this.#view.readOnly
    this.#clear.setAttribute('aria-label', this.#view.clearLabel)
    this.#popover.hidden = !open
    this.#popover.setAttribute('role', this.#view.inline ? 'group' : 'dialog')
    if (this.#view.inline) this.#popover.removeAttribute('aria-modal')
    this.#popover.setAttribute('aria-label', this.#view.pickerLabel)
    this.#previous.setAttribute('aria-label', this.#view.previousMonthLabel)
    this.#next.setAttribute('aria-label', this.#view.nextMonthLabel)
    this.#previous.disabled = this.#view.disabled || !this.#model.canNavigate(-1)
    if (this.#destroyed || revision !== this.#mutationRevision) return false
    this.#next.disabled = this.#view.disabled || !this.#model.canNavigate(1)
    if (this.#destroyed || revision !== this.#mutationRevision) return false
    this.#today.textContent = this.#view.todayLabel
    this.#today.hidden = !this.#view.showToday
    this.#today.disabled = todayDisabled
    const retireNavigation = month && open && !this.#view.disabled && !this.#view.monthYearNavigation
      && (navigationFocus === this.#caption || this.#jump.contains(navigationFocus))
    const retirement = retireNavigation ? observeRetiringFocus(this.element, navigationFocus) : null
    try {
      if (this.#period && (!open || this.#view.disabled || !this.#view.monthYearNavigation)) this.#closePeriod()
      if (this.#destroyed || revision !== this.#mutationRevision) return false
      this.#footer.hidden = Boolean(this.#period || (!this.#view.showToday && !this.#view.clearable))
      this.#footerClear.textContent = this.#view.clearLabel
      this.#footerClear.hidden = !this.#view.clearable
      this.#footerClear.disabled = this.#view.disabled || this.#view.readOnly || !hasSelection(value, this.mode)
      if (month) {
        this.#renderMonths(month, nextMonth)
        if (this.#destroyed || revision !== this.#mutationRevision) return false
        this.#syncPeriod(month)
      }
      if (this.#destroyed || revision !== this.#mutationRevision) return false
      // Hiding the back control can defer its native blur until layout.
      // Retire that still-active control first, so a blur listener gets to
      // choose its own focus destination before we attempt any replacement.
      if (retirement && !this.#period) {
        if (this.#document.hasFocus() && this.#activeElement() === navigationFocus) {
          (navigationFocus as HTMLElement).blur()
          if (this.#destroyed || revision !== this.#mutationRevision) return false
        }
        if (retirement.lost()) {
          this.#calendarFocusTarget().focus({ preventScroll: true })
          if (this.#destroyed || revision !== this.#mutationRevision) return false
        }
        // A host can transfer focus to another document. The old frame's
        // activeElement need not describe the actual focused document.
        if (!this.#document.hasFocus()) this.#queueFocusCheck(true)
      }
    } finally { retirement?.release() }
    // A focused header arrow may become disabled at the newly viewed bound.
    // Restore available calendar focus before the popup's focusout check,
    // unless a host callback has already selected another destination.
    if (month && !this.#period && !this.#view.disabled
      && ((navigationFocus === this.#previous && this.#previous.disabled)
        || (navigationFocus === this.#next && this.#next.disabled))) {
      const focused = this.#activeElement()
      if (!focused || focused === navigationFocus || focused === this.#document.body) {
        this.#calendarFocusTarget().focus({ preventScroll: true })
        if (this.#destroyed || revision !== this.#mutationRevision) return false
      }
    }
    if (this.#open) { this.#attachListeners(); this.#queuePosition() }
    else { this.#detachListeners(); this.#popover.style.removeProperty('transform') }
    this.#lastRender = ready
    return true
  }

  #renderMonths(month: CalendarMonth, next: CalendarMonth | null): void {
    const revision = this.#mutationRevision
    const monthName = createMonthFormatter(this.#view.locale, 'long')(month.month)
    const numberLabel = createNumberFormatter(this.#view.locale, 1, false)
    const title = `${monthName} ${numberLabel(month.year)}`
    if (this.#monthTitle.textContent !== title) this.#monthTitle.textContent = title
    const quickNavigation = this.#view.monthYearNavigation && month.year >= 1 && month.year <= 9999
    this.#caption.hidden = !quickNavigation
    if (this.#destroyed || revision !== this.#mutationRevision) return
    this.#caption.disabled = this.#view.disabled
    if (this.#destroyed || revision !== this.#mutationRevision) return
    this.#monthTitle.classList.toggle('sdp-calendar__title--sr-only', quickNavigation)
    this.#caption.textContent = title
    if (this.#focusedDay === null || ![...month.days, ...(next?.days ?? [])].some(day =>
      !day.disabled && civilDayNumber(day.year, day.month, day.day) === this.#focusedDay
    )) {
      const preferred = month.days.find(day => day.selected && !day.disabled && !day.outside)
        ?? month.days.find(day => !day.disabled && !day.outside)
        ?? month.days.find(day => !day.disabled)
      this.#focusedDay = preferred ? civilDayNumber(preferred.year, preferred.month, preferred.day) : null
    }
    const active = this.#activeElement()
    const ordinal = active && this.#grids.contains(active) ? Number((active as HTMLElement).dataset.dayOrdinal) : NaN
    const focus = Number.isFinite(ordinal) ? observeRetiringFocus(this.#grids, active) : null
    const wasReplacing = this.#replacingGrid
    let departed = false
    this.#replacingGrid = true
    try {
      this.#renderGrid(month, this.#grid, title)
      if (next) {
        const nextTitle = `${createMonthFormatter(this.#view.locale, 'long')(next.month)} ${numberLabel(next.year)}`
        this.#nextTitle.textContent = nextTitle
        this.#renderGrid(next, this.#nextGrid, nextTitle)
      } else this.#nextGrid.replaceChildren()
      this.#repairRovingFocus()
      if (focus && !this.#destroyed && revision === this.#mutationRevision) {
        const lost = focus.lost()
        focus.release()
        if (lost) {
          const previous = this.#dayByOrdinal(ordinal)
          const target = previous && !previous.disabled ? previous : this.#calendarFocusTarget()
          target.focus({ preventScroll: true })
        } else {
          departed = !this.element.contains(this.#activeElement())
        }
      }
    } finally {
      try { focus?.release() }
      finally { this.#replacingGrid = wasReplacing }
    }
    // Focusout intentionally ignores transient focus loss during a grid
    // rebuild. Apply its normal outside-focus check after a real transfer.
    if (departed && !this.#destroyed && revision === this.#mutationRevision) this.#onFocusOut()
  }

  #renderGrid(month: CalendarMonth, grid: HTMLDivElement, title: string): void {
    grid.classList.toggle('has-week-numbers', this.#view.showWeekNumbers)
    grid.setAttribute('aria-label', title)
    const numberLabel = createNumberFormatter(this.#view.locale, 1, false)
    const fragment = this.#document.createDocumentFragment()
    const weekdays = this.#document.createElement('div')
    weekdays.className = 'sdp-calendar__weekdays'
    weekdays.setAttribute('role', 'row')
    if (this.#view.showWeekNumbers) {
      const corner = this.#document.createElement('span')
      corner.className = 'sdp-calendar__weekday'
      corner.setAttribute('aria-hidden', 'true')
      weekdays.append(corner)
    }
    if (this.#labels?.locale !== this.#view.locale) {
      this.#labels = { locale: this.#view.locale, value: createCalendarLabels(this.#view.locale) }
    }
    const labels = this.#labels.value
    for (let index = 0; index < 7; index += 1) {
      const header = this.#document.createElement('span')
      header.className = 'sdp-calendar__weekday'
      header.setAttribute('role', 'columnheader')
      const weekday = (month.weekStartsOn + index) % 7
      const fullLabel = labels.full[weekday] ?? ''
      header.textContent = fullLabel
      header.dataset.compact = labels.compact[weekday] ?? fullLabel
      header.setAttribute('aria-label', fullLabel)
      weekdays.append(header)
    }
    fragment.append(weekdays)
    // The headless calendar is Gregorian regardless of the locale's default
    // calendar (e.g. Buddhist in th-TH or Persian in fa-IR). Accessible labels
    // must describe the same civil day that is displayed in the grid.
    const labelFormatter = labels.date
    for (let rowIndex = 0; rowIndex < month.days.length; rowIndex += 7) {
      const row = this.#document.createElement('div')
      row.className = 'sdp-calendar__week'
      row.setAttribute('role', 'row')
      if (this.#view.showWeekNumbers) {
        const cell = this.#document.createElement('span')
        cell.className = 'sdp-calendar__week-number'
        cell.setAttribute('role', 'rowheader')
        const firstDay = month.days[rowIndex]
        // A Sunday-start row contains days from two ISO weeks. Label the
        // week containing Thursday, matching conventional ISO week displays.
        const startOrdinal = firstDay ? civilDayNumber(firstDay.year, firstDay.month, firstDay.day) : null
        const thursday = startOrdinal === null ? null
          : startOrdinal + ((4 - civilWeekday(startOrdinal) + 7) % 7)
        const weekNumber = thursday === null ? '' : String(isoWeekNumber(thursday))
        cell.textContent = weekNumber ? numberLabel(Number(weekNumber)) : ''
        cell.setAttribute('aria-label', `ISO week ${cell.textContent}`)
        row.append(cell)
      }
      for (const day of month.days.slice(rowIndex, rowIndex + 7)) {
        row.append(this.#renderDay(day, labelFormatter, numberLabel))
      }
      fragment.append(row)
    }
    grid.replaceChildren(fragment)
  }

  #renderDay(day: CalendarDay, formatter: (date: Date) => string, numberLabel: (value: number) => string): HTMLElement {
    const cell = this.#document.createElement('div')
    cell.className = 'sdp-calendar__cell'
    cell.setAttribute('role', 'gridcell')
    // Keep an empty outside-day cell for the grid's column geometry, but
    // do not announce a selection for a date that is not represented here.
    if (day.outside && !this.#view.showOutsideDays) return cell
    const element = this.#document.createElement('button')
    element.type = 'button'
    element.className = 'sdp-calendar__day'
    element.textContent = numberLabel(day.day)
    const ordinal = civilDayNumber(day.year, day.month, day.day)
    element.dataset.dayOrdinal = String(ordinal)
    // Read-only dates remain focusable for keyboard navigation and screen readers.
    const duplicate = day.outside && this.#view.months === 2
    if (duplicate && day.disabled) this.#unavailableOutsideDays.add(element)
    element.disabled = day.disabled || this.#view.disabled || duplicate
    if (duplicate) element.setAttribute('aria-hidden', 'true')
    if (this.#view.readOnly) element.setAttribute('aria-disabled', 'true')
    element.tabIndex = !duplicate && this.#focusedDay === ordinal ? 0 : -1
    element.classList.toggle('is-outside', day.outside)
    element.classList.toggle('is-today', day.today)
    element.classList.toggle('is-selected', day.selected)
    element.classList.toggle('is-range-start', day.rangeStart)
    element.classList.toggle('is-range-end', day.rangeEnd)
    element.classList.toggle('is-in-range', day.inRange)
    element.classList.toggle('is-preview', day.preview)
    if (day.today) element.setAttribute('aria-current', 'date')
    // Every represented cell describes its nominal civil day, even when
    // that day has no selectable local instant. At the Date limits the
    // nominal UTC carrier may itself overflow; retain the civil fallback.
    const nominal = new Date(0)
    nominal.setUTCFullYear(day.year, day.month - 1, day.day)
    if (Number.isFinite(nominal.getTime())) element.setAttribute('aria-label', formatter(nominal))
    else element.setAttribute('aria-label', `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`)
    cell.append(element)
    this.#syncDayCellSelection(element)
    return cell
  }

  #syncDayCellSelection(button: HTMLButtonElement): void {
    const cell = button.parentElement
    if (!cell) return
    if (button.getAttribute('aria-hidden') === 'true') {
      cell.removeAttribute('aria-selected')
      return
    }
    // A completed inclusive range selects its interior as well as both
    // endpoints; a pending hover preview is not a committed selection.
    const selected = String(button.classList.contains('is-selected')
      || (button.classList.contains('is-in-range') && !button.classList.contains('is-preview')))
    if (cell.getAttribute('aria-selected') !== selected) cell.setAttribute('aria-selected', selected)
  }

  #handleOutsidePointer = (event: PointerEvent, inside: boolean): void => {
    if (!this.#open) return
    if (inside) {
      this.#internalPointerId = event.pointerId
      this.#deferredPointerFocus = false
      this.#clearFocusCheck()
      return
    }
    this.#internalPointerId = null
    this.#deferredPointerFocus = false
    this.close()
  }
  #handleInternalPointerEnd = (event: PointerEvent): void => {
    if (this.#internalPointerId !== event.pointerId) return
    this.#internalPointerId = null
    const deferred = this.#deferredPointerFocus
    this.#deferredPointerFocus = false
    if (!deferred) return
    // A real focus transfer can occur while an internal pointer suppresses
    // the focusout check. Reconcile it after the gesture, but do not treat
    // unclaimed body focus from a blank internal click as a departure.
    const focus = this.#activeElement()
    const documentFocused = this.#document.hasFocus()
    if (!documentFocused || (focus && focus !== this.#document.body
      && focus !== this.#document.documentElement && !this.element.contains(focus))) {
      this.#queueFocusCheck(!documentFocused, true)
    }
  }
  #handleViewport = (): void => this.#queuePosition()
  #attachListeners(): void {
    if (this.#listening || this.#destroyed) return
    this.#releasePointerDown = listenTreeEvent(this.element, 'pointerdown', this.#handleOutsidePointer)
    this.#document.addEventListener('pointerup', this.#handleInternalPointerEnd, true)
    this.#document.addEventListener('pointercancel', this.#handleInternalPointerEnd, true)
    const window = this.#document.defaultView
    window?.addEventListener('resize', this.#handleViewport, { passive: true })
    window?.addEventListener('scroll', this.#handleViewport, true)
    this.#releaseShadowScroll = listenShadowAncestorScroll(this.element, this.#handleViewport)
    this.#listening = true
    this.#releaseAnchorResize = observePopoverAnchor(this.element, this.#handleViewport)
  }
  #detachListeners(): void {
    this.#clearFocusCheck()
    this.#releaseAnchorResize?.()
    this.#releaseAnchorResize = undefined
    if (this.#listening) {
      this.#releasePointerDown?.()
      this.#releasePointerDown = null
      this.#document.removeEventListener('pointerup', this.#handleInternalPointerEnd, true)
      this.#document.removeEventListener('pointercancel', this.#handleInternalPointerEnd, true)
      this.#internalPointerId = null
      this.#deferredPointerFocus = false
      const window = this.#document.defaultView
      window?.removeEventListener('resize', this.#handleViewport)
      window?.removeEventListener('scroll', this.#handleViewport, true)
      this.#releaseShadowScroll?.()
      this.#releaseShadowScroll = null
      this.#listening = false
    }
    if (this.#positionFrame !== null) {
      this.#document.defaultView?.cancelAnimationFrame(this.#positionFrame)
      this.#positionFrame = null
    }
  }
  #queuePosition(): void {
    if (this.#destroyed || !this.#open || this.#positionFrame !== null) return
    const window = this.#document.defaultView
    if (!window) return
    this.#positionFrame = window.requestAnimationFrame(() => { this.#positionFrame = null; this.#position() })
  }
  #position(): void {
    if (this.#destroyed || !this.#open) return
    const window = this.#document.defaultView
    if (!window) return
    this.#popover.style.removeProperty('top')
    this.#popover.style.removeProperty('bottom')
    this.#popover.style.removeProperty('transform')
    // Recalculate against the intrinsic height, not the previous viewport cap.
    this.#popover.style.removeProperty('max-height')
    const anchor = this.element.getBoundingClientRect()
    const popover = this.#popover.getBoundingClientRect()
    const placement = resolvePopoverVerticalPlacement({
      anchorTop: anchor.top, anchorBottom: anchor.bottom,
      popoverHeight: popover.height, viewportHeight: window.innerHeight,
      gap: 7, viewportPadding: 8,
    })
    if (placement.openAbove) {
      this.#popover.style.top = 'auto'
      this.#popover.style.bottom = 'calc(100% + 0.4rem)'
    }
    this.#popover.style.maxHeight = `${placement.maxHeight}px`
    const rect = this.#popover.getBoundingClientRect()
    let shift = 0
    if (rect.left < 8) shift += 8 - rect.left
    if (rect.right > window.innerWidth - 8) shift -= rect.right - window.innerWidth + 8
    if (shift) this.#popover.style.transform = `translateX(${shift}px)`
  }
}

function daysInMonthSafe(year: number, month: number): number {
  const next = shiftCalendarMonth(year, month, 1)
  return civilDayNumber(next.year, next.month, 1) - civilDayNumber(year, month, 1)
}

function civilOrdinalToDate(ordinal: number): Date | null {
  const { year, month, day } = civilDayParts(ordinal)
  // Match the core's day-existence semantics: an extreme Date or a local day
  // with a noon transition may exist even when its 12:00 wall-clock does not.
  const interval = dayInterval(year, month, day, false)
  return interval ? interval[0] : null
}
function isoWeekNumber(ordinal: number): number {
  const weekday = (civilWeekday(ordinal) + 6) % 7
  const thursday = ordinal + 3 - weekday
  const year = civilDayParts(thursday).year
  const jan4 = civilDayNumber(year, 1, 4)
  const firstThursday = jan4 + 3 - ((civilWeekday(jan4) + 6) % 7)
  return 1 + Math.floor((thursday - firstThursday) / 7)
}

export { captureOptions as captureCalendarWidgetOptions }
