import { shouldIgnoreKey } from './keyboard.js'
import { nextGeneratedId } from './generated-id.js'
import { captureFocusOwner } from './focus-ownership.js'
import { listenShadowAncestorScroll, listenTreeEvent } from './tree-event.js'
import {
  DatePickerController,
  cloneDate,
  createMonthFormatter,
  createNumberFormatter,
  formatDatePickerValue,
  isValidDate,
  type DatePart,
  type DatePickerChangeReason,
  type DatePickerOptions,
  type DatePickerSnapshot,
  type MonthDisplay,
} from '../core/index.js'
import { observePopoverAnchor, resolvePopoverVerticalPlacement } from './PopoverPlacement.js'
import { normalizeVisibleItems, WheelColumn, type WheelItem } from './WheelColumn.js'
import { dispatchPickerChange, wheelChangeDetail, type InternalWheelEvents, type WheelChangeDetailMapper } from './change-event.js'

export interface DatePickerWidgetOptions extends DatePickerOptions {
  readonly value?: Date | null
  readonly inline?: boolean
  readonly timeOnly?: boolean
  readonly precision?: 'day' | 'month' | 'year'
  readonly visibleRows?: number
  readonly locale?: string
  readonly monthDisplay?: MonthDisplay
  readonly formatMonth?: ((month: number, locale: string) => string) | null
  readonly placeholder?: string
  readonly clearable?: boolean
  readonly disabled?: boolean
  readonly loop?: boolean
  readonly showNow?: boolean
  readonly popoverAlign?: 'start' | 'end'
  readonly nowLabel?: string
  readonly clearLabel?: string
  readonly pickerLabel?: string
  readonly dayLabel?: string
  readonly monthLabel?: string
  readonly yearLabel?: string
  readonly hourLabel?: string
  readonly minuteLabel?: string
  readonly invalid?: boolean
  readonly triggerId?: string | null
  readonly ariaLabel?: string | null
  readonly ariaLabelledby?: string | null
  readonly ariaDescribedby?: string | null
  readonly formatValue?: ((value: Date) => string) | null
  readonly onChange?: ((value: Date | null, reason: DatePickerChangeReason) => void) | null
}

interface ViewOptions {
  inline: boolean
  timeOnly: boolean
  precision: 'day' | 'month' | 'year'
  visibleRows: number
  locale: string
  monthDisplay: MonthDisplay
  formatMonth: ((month: number, locale: string) => string) | null
  placeholder: string
  clearable: boolean
  disabled: boolean
  loop: boolean
  showNow: boolean
  popoverAlign: 'start' | 'end'
  nowLabel: string
  clearLabel: string
  pickerLabel: string
  dayLabel: string
  monthLabel: string
  yearLabel: string
  hourLabel: string
  minuteLabel: string
  invalid: boolean
  triggerId: string | undefined
  ariaLabel: string | undefined
  ariaLabelledby: string | undefined
  ariaDescribedby: string | undefined
  formatValue: ((value: Date) => string) | null
  onChange: ((value: Date | null, reason: DatePickerChangeReason) => void) | null
}

interface PreparedRender {
  readonly open: boolean
  readonly value: Date | null
  readonly invalid: boolean
  readonly formatted: string
  readonly snapshot: DatePickerSnapshot | null
  readonly items: Readonly<Record<DatePart, readonly WheelItem[]>> | null
}

export interface DatePickerChangeDetail {
  readonly value: Date | null
  readonly reason: DatePickerChangeReason
}

const PICKER_ID_KEY = Symbol.for('@shelamkoff/date-picker/instance-id')

const CORE_OPTION_KEYS = [
  'enableTime',
  'minDate',
  'maxDate',
  'pastYears',
  'futureYears',
  'minuteStep',
  'now',
] as const

// Internal structural-field inventory shared by wheel adapters.
export const WIDGET_OPTION_KEYS = [
  ...CORE_OPTION_KEYS,
  'value', 'inline', 'timeOnly', 'precision', 'visibleRows', 'locale', 'monthDisplay',
  'formatMonth', 'placeholder', 'clearable', 'disabled', 'loop', 'showNow', 'popoverAlign',
  'nowLabel', 'clearLabel', 'pickerLabel', 'dayLabel', 'monthLabel', 'yearLabel', 'hourLabel',
  'minuteLabel', 'invalid', 'triggerId', 'ariaLabel', 'ariaLabelledby', 'ariaDescribedby',
  'formatValue', 'onChange',
] as const satisfies readonly (keyof DatePickerWidgetOptions)[]

// The prepared render and the live controller must consume the same patch.
// Capture structural fields once, cloning dates before a later accessor
// or formatter can change the caller's Date objects.
function captureOptions(options: DatePickerWidgetOptions & InternalWheelEvents): DatePickerWidgetOptions & InternalWheelEvents {
  const snapshot: DatePickerWidgetOptions & InternalWheelEvents = {}
  for (const key of WIDGET_OPTION_KEYS) {
    if (!(key in options)) continue
    const value = options[key]
    Object.assign(snapshot, {
      [key]: (key === 'value' || key === 'minDate' || key === 'maxDate') && isValidDate(value) ? cloneDate(value) : value,
    })
  }
  if (wheelChangeDetail in options) Object.assign(snapshot, { [wheelChangeDetail]: options[wheelChangeDetail] })
  return snapshot
}

// Editable adapters construct the wheel before mounting their input. Share
// eligibility and retirement for that one construction without changing
// public widget options or retaining a registry entry afterward.
interface WheelSelectionGuard {
  readonly allowed: () => boolean
  readonly registerRetirement: (retire: () => void) => void
}
const selectionGuards = new WeakMap<HTMLElement, WheelSelectionGuard>()

export function withWheelSelectionGuard<T>(host: HTMLElement, guard: WheelSelectionGuard, create: () => T): T {
  const previous = selectionGuards.get(host)
  selectionGuards.set(host, guard)
  try { return create() }
  finally {
    if (previous) selectionGuards.set(host, previous)
    else selectionGuards.delete(host)
  }
}

// Adapters must resolve their own option getters after acquiring the wheel's
// mutation revision, not before forwarding a potentially stale patch.
export const updateWheelOptions = Symbol('updateWheelOptions')

export class DatePicker {
  readonly host: HTMLElement
  readonly element: HTMLDivElement

  readonly #eventMapper: WheelChangeDetailMapper | undefined
  readonly #selectionAllowed: (() => boolean) | undefined
  #controller: DatePickerController
  #view: ViewOptions
  #document: Document
  #trigger: HTMLButtonElement
  #valueElement: HTMLSpanElement
  #clearButton: HTMLButtonElement
  #popover: HTMLDivElement
  readonly #wheelsViewport: HTMLDivElement
  #nowButton: HTMLButtonElement
  #timeSeparator: HTMLDivElement
  #colon: HTMLSpanElement
  #dayWheel: WheelColumn
  #monthWheel: WheelColumn
  #yearWheel: WheelColumn
  #hourWheel: WheelColumn
  #minuteWheel: WheelColumn
  #documentListening = false
  #releasePointerDown: (() => void) | null = null
  #releaseShadowScroll: (() => void) | null = null
  #viewportListening = false
  #releaseAnchorResize: (() => void) | undefined
  #positionFramePending = false
  #cancelPositionFrame: (() => void) | undefined
  #focusCheckTimer: ReturnType<typeof setTimeout> | undefined
  #internalPointerId: number | null = null
  #destroyed = false
  #valueId: string
  #popoverId: string
  #lastRender: PreparedRender | undefined
  #mutationRevision = 0
  #wheelsInteractive = false
  #openFocusGeneration = 0

  constructor(host: HTMLElement, options: DatePickerWidgetOptions = {}) {
    if (!isElementHost(host)) throw new TypeError('DatePicker host must be an HTMLElement-like DOM element')

    const ownerDocument = host.ownerDocument ?? globalThis.document
    if (!ownerDocument) throw new TypeError('DatePicker host must belong to a DOM Document')

    options = captureOptions(options)
    this.host = host
    const selectionGuard = selectionGuards.get(host)
    this.#selectionAllowed = selectionGuard?.allowed
    this.#document = ownerDocument
    this.#eventMapper = (options as DatePickerWidgetOptions & InternalWheelEvents)[wheelChangeDetail]
    this.#view = resolveViewOptions(null, options)
    this.#controller = new DatePickerController(this.#view.timeOnly ? { ...options, enableTime: true } : options, options.value ?? null)
    if (this.#view.inline) this.#controller.open()

    const id = nextGeneratedId(host, PICKER_ID_KEY, id => ({ ids: [`sdp-value-${id}`, `sdp-popover-${id}`] }), this.#view.triggerId)
    this.#valueId = `sdp-value-${id}`
    this.#popoverId = `sdp-popover-${id}`

    const root = this.#document.createElement('div')
    root.className = 'sdp-datepicker'
    root.classList.toggle('sdp-datepicker--inline', this.#view.inline)
    root.dataset.sdpDatepicker = ''
    root.addEventListener('keydown', this.#handleKeydown, true)
    root.addEventListener('focusout', this.#handleFocusOut)
    this.element = root

    const control = this.#document.createElement('div')
    control.className = 'sdp-datepicker__control'
    control.hidden = this.#view.inline
    root.append(control)

    const trigger = this.#document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'sdp-datepicker__trigger'
    trigger.setAttribute('aria-haspopup', 'dialog')
    trigger.setAttribute('aria-controls', this.#popoverId)
    trigger.addEventListener('click', this.#handleTriggerClick)
    control.append(trigger)
    this.#trigger = trigger

    const calendarIcon = icon(this.#document, 'calendar')
    calendarIcon.classList.add('sdp-datepicker__icon')
    trigger.append(calendarIcon)

    const valueElement = this.#document.createElement('span')
    valueElement.id = this.#valueId
    valueElement.className = 'sdp-datepicker__value'
    trigger.append(valueElement)
    this.#valueElement = valueElement

    const clearButton = this.#document.createElement('button')
    clearButton.type = 'button'
    clearButton.className = 'sdp-datepicker__clear'
    const clearIcon = icon(this.#document, 'clear')
    clearIcon.classList.add('sdp-datepicker__clear-icon')
    clearButton.append(clearIcon)
    clearButton.addEventListener('click', this.#handleClearClick)
    control.append(clearButton)
    this.#clearButton = clearButton

    const popover = this.#document.createElement('div')
    popover.id = this.#popoverId
    popover.className = 'sdp-datepicker__popover'
    popover.setAttribute('role', this.#view.inline ? 'group' : 'dialog')
    if (!this.#view.inline) popover.setAttribute('aria-modal', 'false')
    root.append(popover)
    this.#popover = popover

    const wheels = this.#document.createElement('div')
    wheels.className = 'sdp-datepicker__wheels'
    this.#wheelsViewport = wheels
    popover.append(wheels)

    const highlight = this.#document.createElement('div')
    highlight.className = 'sdp-datepicker__highlight'
    highlight.setAttribute('aria-hidden', 'true')
    wheels.append(highlight)

    const columns = this.#document.createElement('div')
    columns.className = 'sdp-datepicker__columns'
    wheels.append(columns)

    this.#dayWheel = this.#createWheel(this.#view.dayLabel, '3.25rem', 'day')
    this.#monthWheel = this.#createWheel(this.#view.monthLabel, '5.5rem', 'month')
    this.#yearWheel = this.#createWheel(this.#view.yearLabel, '4.5rem', 'year')
    columns.append(this.#dayWheel.element, this.#monthWheel.element, this.#yearWheel.element)
    this.#dayWheel.element.hidden = this.#view.timeOnly || this.#view.precision !== 'day'
    this.#monthWheel.element.hidden = this.#view.timeOnly || this.#view.precision === 'year'
    this.#yearWheel.element.hidden = this.#view.timeOnly

    const timeSeparator = this.#document.createElement('div')
    timeSeparator.className = 'sdp-datepicker__time-separator'
    timeSeparator.setAttribute('aria-hidden', 'true')
    columns.append(timeSeparator)
    this.#timeSeparator = timeSeparator

    this.#hourWheel = this.#createWheel(this.#view.hourLabel, '3.25rem', 'hour')
    columns.append(this.#hourWheel.element)

    const colon = this.#document.createElement('span')
    colon.className = 'sdp-datepicker__colon'
    colon.textContent = ':'
    colon.setAttribute('aria-hidden', 'true')
    columns.append(colon)
    this.#colon = colon

    this.#minuteWheel = this.#createWheel(this.#view.minuteLabel, '3.25rem', 'minute')
    columns.append(this.#minuteWheel.element)

    const nowButton = this.#document.createElement('button')
    nowButton.type = 'button'
    nowButton.className = 'sdp-datepicker__now'
    const clockIcon = icon(this.#document, 'clock')
    clockIcon.classList.add('sdp-datepicker__now-icon')
    nowButton.append(clockIcon)
    const nowText = this.#document.createElement('span')
    nowText.className = 'sdp-datepicker__now-label'
    nowButton.append(nowText)
    nowButton.addEventListener('click', this.#handleNowClick)
    const actions = this.#document.createElement('div')
    actions.className = 'sdp-datepicker__actions'
    actions.append(nowButton)
    if (this.#view.inline) {
      clearButton.className = 'sdp-datepicker__now'
      clearIcon.className = 'sdp-datepicker__now-icon'
      actions.append(clearButton)
    }
    popover.append(actions)
    this.#nowButton = nowButton

    this.#setWheelsInteractive(false)
    try {
      this.#render()
    }
    catch (error) {
      this.destroy()
      throw error
    }
    host.append(root)
    if (this.#view.inline) this.#recenterOpenWheels()
    selectionGuard?.registerRetirement(() => {
      if (this.#destroyed) return
      this.#cancelWheelGestures()
      this.#recenterOpenWheels()
    })
  }

  get value(): Date | null {
    return this.#controller.value
  }

  set value(value: Date | null) {
    this.setValue(value)
  }

  get isOpen(): boolean {
    return this.#controller.isOpen
  }

  get snapshot(): DatePickerSnapshot {
    return this.#controller.snapshot
  }

  setValue(value: Date | null): void {
    this.#assertAlive()
    this.#cancelWheelGestures()
    this.#mutateAndRender(() => this.#controller.setValue(value))
    this.#recenterOpenWheels()
  }

  update(options: Partial<DatePickerWidgetOptions>): void {
    this[updateWheelOptions](() => options)
  }

  [updateWheelOptions](read: () => Partial<DatePickerWidgetOptions>): void {
    this.#assertAlive()
    const revision = ++this.#mutationRevision
    try {
      const snapshot = captureOptions(read())
      if (this.#destroyed || revision !== this.#mutationRevision) return
      this.#applyOptions(snapshot, revision)
    }
    catch (error) {
      if (!this.#destroyed && revision === this.#mutationRevision) this.#mutationRevision -= 1
      throw error
    }
  }

  #applyOptions(options: Partial<DatePickerWidgetOptions>, revision: number): void {
    if (hasOwn(options, 'value') && options.value != null && !isValidDate(options.value)) {
      throw new RangeError('value must be null or a valid Date')
    }

    const nextView = resolveViewOptions(this.#view, options)
    if (nextView.inline !== this.#view.inline || nextView.timeOnly !== this.#view.timeOnly || nextView.precision !== this.#view.precision) {
      throw new RangeError('inline, timeOnly and precision cannot be changed after construction')
    }
    if (nextView.timeOnly && options.enableTime === false) options = { ...options, enableTime: true }
    const hasValue = hasOwn(options, 'value') && options.value !== undefined
    const hasCoreOptions = CORE_OPTION_KEYS.some(key => options[key] !== undefined)

    // User formatters must finish before either configuration or DOM is changed.
    let prepared: PreparedRender | undefined
    if (nextView.formatValue || nextView.formatMonth) {
      const current = this.#controller.snapshot
      const candidate = new DatePickerController({ ...current.options, now: () => current.draft }, current.draft)
      candidate.setValue(current.value)
      if (current.isOpen) candidate.open(current.draft)
      if (hasValue) candidate.configure(options, { value: options.value ?? null })
      else if (hasCoreOptions) candidate.setOptions(options)
      if (nextView.disabled && !nextView.inline) candidate.close()
      prepared = this.#prepareRender(candidate, nextView)
    }
    if (this.#destroyed || revision !== this.#mutationRevision) return

    if (hasValue || hasCoreOptions) {
      this.#cancelWheelGestures()
      if (hasValue) this.#controller.configure(options, { value: options.value ?? null })
      else this.#controller.setOptions(options)
    }

    this.#view = nextView
    if (this.#view.disabled && !this.#view.inline && this.#controller.isOpen) this.#controller.close()
    if (this.#render(prepared, revision) && (hasValue || hasCoreOptions)) this.#recenterOpenWheels()
  }

  open(): void {
    this.#assertAlive()
    if (this.#view.disabled || this.#view.inline) return

    const stillOwnsFocus = captureFocusOwner(this.element)
    this.#cancelWheelGestures()
    if (!this.#mutateAndRender(() => this.#controller.open()).rendered) return
    const generation = ++this.#openFocusGeneration
    this.#setWheelsInteractive(true)
    this.#recenterOpenWheels()
    this.#queuePopoverPosition()

    queueMicrotask(() => {
      if (!this.#destroyed && this.#controller.isOpen && generation === this.#openFocusGeneration && stillOwnsFocus()) this.#firstWheel().focus()
    })
  }

  close(): void {
    if (this.#destroyed || this.#view.inline) return
    this.#setWheelsInteractive(false)
    this.#mutateAndRender(() => this.#controller.close())
  }

  toggle(): void {
    this.#assertAlive()
    this.#controller.isOpen ? this.close() : this.open()
  }

  clear(): void {
    this.#assertAlive()
    if (this.#view.disabled || this.#controller.value === null) return

    const activeBefore = activeElementFor(this.element)
    const restoreFocus = isNodeLike(activeBefore) && this.element.contains(activeBefore)

    this.#setWheelsInteractive(false)
    const { rendered } = this.#mutateAndRender(() => {
      this.#controller.clear()
      if (!this.#view.inline) this.#controller.close()
    })
    if (!rendered) return
    this.#publishChange(null, 'clear')

    queueMicrotask(() => {
      if (this.#destroyed || !restoreFocus || (!this.#view.inline && this.#controller.isOpen)) return
      const active = activeElementFor(this.element)
      const focusFellBack = active == null
        || active === this.#document.body
        || active === this.#document.documentElement
      if (focusFellBack || (isNodeLike(active) && this.element.contains(active))) this.focus()
    })
  }

  selectNow(): void {
    this.#assertAlive()
    if (this.#view.disabled) return

    const before = this.#controller.value?.getTime() ?? null
    this.#cancelWheelGestures()
    const { result: next, rendered } = this.#mutateAndRender(() => this.#controller.selectNow())
    if (!rendered) return
    this.#recenterOpenWheels()
    if (before !== next.getTime()) this.#publishChange(next, 'now')
  }

  focus(): void {
    this.#assertAlive()
    if (this.#view.inline) this.#firstWheel().focus()
    else this.#trigger.focus()
  }

  #firstWheel(): WheelColumn {
    if (this.#view.timeOnly) return this.#hourWheel
    if (this.#view.precision === 'month') return this.#monthWheel
    return this.#view.precision === 'year' ? this.#yearWheel : this.#dayWheel
  }

  destroy(): void {
    if (this.#destroyed) return
    this.#mutationRevision += 1
    this.#destroyed = true
    this.#controller.close()
    this.#detachDocumentPointer()
    this.#detachViewportListeners()
    this.#setWheelsInteractive(false)
    this.#dayWheel.destroy()
    this.#monthWheel.destroy()
    this.#yearWheel.destroy()
    this.#hourWheel.destroy()
    this.#minuteWheel.destroy()
    this.element.removeEventListener('keydown', this.#handleKeydown, true)
    this.element.removeEventListener('focusout', this.#handleFocusOut)
    this.#trigger.removeEventListener('click', this.#handleTriggerClick)
    this.#clearButton.removeEventListener('click', this.#handleClearClick)
    this.#nowButton.removeEventListener('click', this.#handleNowClick)
    this.element.remove()
  }

  #createWheel(label: string, width: string, part: DatePart): WheelColumn {
    return new WheelColumn({
      document: this.#document,
      idHost: this.host,
      ariaLabel: label,
      columnWidth: width,
      loop: this.#view.loop,
      signedInput: part === 'year',
      selectionAllowed: this.#selectionAllowed,
      onChange: value => this.#selectPart(part, value),
      // A focused wheel always displays the draft. Confirming that same
      // option still creates a selection when no public value exists yet.
      onConfirm: value => {
        if ((this.#selectionAllowed?.() ?? true) && this.#controller.value === null) this.#selectPart(part, value)
      },
    })
  }

  #selectPart(part: DatePart, value: number): void {
    if (this.#destroyed || this.#view.disabled || !this.#controller.isOpen) return

    const before = this.#controller.value?.getTime() ?? null
    const { result: selected, rendered } = this.#mutateAndRender(() => this.#controller.select(part, value))
    if (!rendered) return
    if (!selected) {
      this.#wheelForPart(part).recenter()
      return
    }

    const next = this.#controller.value
    if (next && before !== next.getTime()) this.#publishChange(next, 'select')
  }

  #wheelForPart(part: DatePart): WheelColumn {
    switch (part) {
      case 'day': return this.#dayWheel
      case 'month': return this.#monthWheel
      case 'year': return this.#yearWheel
      case 'hour': return this.#hourWheel
      case 'minute': return this.#minuteWheel
    }
  }

  #assertAlive(): void {
    if (this.#destroyed) throw new Error('DatePicker has been destroyed')
  }

  #publishChange(value: Date | null, reason: DatePickerChangeReason): void {
    const cloned = value ? cloneDate(value) : null
    const detail = this.#eventMapper ? this.#eventMapper(cloned, reason) : { value: cloned, reason }
    this.#view.onChange?.(cloned ? cloneDate(cloned) : null, reason)
    if (detail) dispatchPickerChange(this.host, detail)
  }

  #mutateAndRender<T>(mutate: () => T): { readonly result: T; readonly rendered: boolean } {
    const revision = ++this.#mutationRevision
    const previous = this.#view.formatValue || this.#view.formatMonth ? this.#controller.snapshot : null
    const previousRender = this.#lastRender
    try {
      const result = mutate()
      const rendered = !this.#destroyed && revision === this.#mutationRevision && this.#render(undefined, revision)
      return { result, rendered }
    }
    catch (error) {
      if (previous && !this.#destroyed && revision === this.#mutationRevision) {
        // The widget owns this controller; no external subscriptions are emitted.
        this.#controller.setValue(previous.draft)
        this.#controller.setValue(previous.value)
        if (previous.isOpen) this.#controller.open(previous.draft)
        else this.#controller.close()
        if (previousRender) this.#render(previousRender)
        this.#setWheelsInteractive(previous.isOpen)
      }
      if (!this.#destroyed && revision === this.#mutationRevision) this.#mutationRevision -= 1
      throw error
    }
  }

  #prepareRender(controller = this.#controller, view = this.#view): PreparedRender {
    const open = controller.isOpen
    const value = controller.value
    const formatted = value
      ? view.formatValue?.(cloneDate(value))
        ?? formatDatePickerValue(value, controller.enableTime, view.locale)
      : ''
    const snapshot = open ? controller.snapshot : null
    let items: PreparedRender['items'] = null
    if (snapshot) {
      const customMonthFormatter = view.formatMonth
      const monthLabel = customMonthFormatter
        ? (month: number): string => formatCustomMonth(customMonthFormatter, month, view.locale)
        : createMonthFormatter(view.locale, view.monthDisplay)
      const twoDigits = createNumberFormatter(view.locale, 2, false)
      const yearLabel = createNumberFormatter(view.locale, 1, false)
      // Textual month labels still accept numbers in the widget's locale.
      // Keep that alias separate from the label rendered in the wheel.
      const monthNumericLabel = customMonthFormatter || (view.monthDisplay !== 'numeric' && view.monthDisplay !== '2-digit')
        ? yearLabel : undefined
      items = {
        // Keep the wheel instances stable but do not allocate option nodes or
        // invoke formatters for parts hidden by the widget's fixed precision.
        day: view.timeOnly || view.precision !== 'day' ? [] : numberItems(snapshot.columns.days, twoDigits),
        month: view.timeOnly || view.precision === 'year' ? [] : numberItems(snapshot.columns.months, monthLabel, monthNumericLabel),
        year: view.timeOnly ? [] : numberItems(snapshot.columns.years, yearLabel),
        hour: snapshot.options.enableTime ? numberItems(snapshot.columns.hours, twoDigits) : [],
        minute: snapshot.options.enableTime ? numberItems(snapshot.columns.minutes, twoDigits) : [],
      }
    }
    return { open, value, formatted, snapshot, items, invalid: view.invalid || controller.isOutOfRange }
  }

  #render(prepared?: PreparedRender, revision = this.#mutationRevision): boolean {
    const ready = prepared ?? this.#prepareRender()
    if (this.#destroyed || revision !== this.#mutationRevision) return false
    const { open, value, invalid, formatted, snapshot, items } = ready

    this.element.classList.toggle('is-disabled', this.#view.disabled)
    this.element.classList.toggle('is-invalid', invalid)
    this.#trigger.parentElement?.classList.toggle('is-open', open)

    this.#trigger.disabled = this.#view.disabled
    // Chromium can make a scrollable viewport with no tabbable children a
    // tab stop of its own. Do not retain that fallback in a disabled widget.
    if (this.#view.disabled) this.#wheelsViewport.tabIndex = -1
    else this.#wheelsViewport.removeAttribute('tabindex')
    if (this.#view.triggerId) this.#trigger.id = this.#view.triggerId
    else this.#trigger.removeAttribute('id')
    this.#trigger.setAttribute('aria-expanded', String(open))
    setOptionalAttribute(this.#trigger, 'aria-describedby', this.#view.ariaDescribedby)
    setOptionalAttribute(this.#trigger, 'aria-invalid', invalid ? 'true' : undefined)

    this.#valueElement.textContent = formatted || this.#view.placeholder
    this.#valueElement.classList.toggle('is-placeholder', !formatted)

    if (this.#view.ariaLabelledby) {
      this.#trigger.setAttribute('aria-labelledby', `${this.#view.ariaLabelledby} ${this.#valueId}`)
      this.#trigger.removeAttribute('aria-label')
    }
    else {
      this.#trigger.removeAttribute('aria-labelledby')
      setOptionalAttribute(
        this.#trigger,
        'aria-label',
        this.#view.ariaLabel ? `${this.#view.ariaLabel}, ${formatted || this.#view.placeholder}` : undefined,
      )
    }

    this.#clearButton.hidden = !(this.#view.clearable && value)
    this.#clearButton.disabled = this.#view.disabled
    this.#clearButton.setAttribute('aria-label', this.#view.clearLabel)
    this.#clearButton.title = this.#view.clearLabel

    this.#popover.hidden = !open
    this.#popover.classList.toggle('sdp-datepicker__popover--start', this.#view.popoverAlign === 'start')
    this.#popover.classList.toggle('sdp-datepicker__popover--end', this.#view.popoverAlign === 'end')
    this.#popover.setAttribute('aria-label', this.#view.pickerLabel)

    this.#dayWheel.setAriaLabel(this.#view.dayLabel)
    this.#monthWheel.setAriaLabel(this.#view.monthLabel)
    this.#yearWheel.setAriaLabel(this.#view.yearLabel)
    this.#hourWheel.setAriaLabel(this.#view.hourLabel)
    this.#minuteWheel.setAriaLabel(this.#view.minuteLabel)
    this.#dayWheel.setLoop(this.#view.loop)
    this.#monthWheel.setLoop(this.#view.loop)
    this.#yearWheel.setLoop(this.#view.loop)
    this.#hourWheel.setLoop(this.#view.loop)
    this.#minuteWheel.setLoop(this.#view.loop)
    for (const wheel of [this.#dayWheel, this.#monthWheel, this.#yearWheel, this.#hourWheel, this.#minuteWheel]) wheel.setVisibleItems(this.#view.visibleRows)

    if (snapshot && items) {
      this.#monthWheel.element.style.width = monthWheelWidth(this.#view)
      this.#dayWheel.setItems(items.day, snapshot.parts.day, this.#view.locale)
      this.#monthWheel.setItems(items.month, snapshot.parts.month, this.#view.locale)
      this.#yearWheel.setItems(items.year, snapshot.parts.year, this.#view.locale)
      this.#hourWheel.setItems(items.hour, snapshot.parts.hour, this.#view.locale)
      this.#minuteWheel.setItems(items.minute, snapshot.parts.minute, this.#view.locale)

      const showTime = snapshot.options.enableTime
      this.#timeSeparator.hidden = !showTime || this.#view.timeOnly
      this.#hourWheel.element.hidden = !showTime
      this.#colon.hidden = !showTime
      this.#minuteWheel.element.hidden = !showTime
      this.#queuePopoverPosition()
    }
    else {
      this.#setWheelsInteractive(false)
      this.#resetPopoverPosition()
    }

    this.#nowButton.hidden = !this.#view.showNow
    this.#nowButton.disabled = this.#view.disabled
    const nowText = this.#nowButton.querySelector<HTMLElement>('.sdp-datepicker__now-label')
    if (nowText) nowText.textContent = this.#view.nowLabel

    if (open && !this.#view.disabled && !this.#wheelsInteractive) {
      this.#setWheelsInteractive(true)
      this.#recenterOpenWheels()
    } else if (this.#view.disabled && this.#wheelsInteractive) this.#setWheelsInteractive(false)

    if (open && !this.#view.inline) {
      this.#attachDocumentPointer()
      this.#attachViewportListeners()
    }
    else {
      this.#detachDocumentPointer()
      this.#detachViewportListeners()
    }
    this.#lastRender = ready
    return true
  }

  #cancelWheelGestures(): void {
    this.#dayWheel.cancelPendingSelection()
    this.#monthWheel.cancelPendingSelection()
    this.#yearWheel.cancelPendingSelection()
    this.#hourWheel.cancelPendingSelection()
    this.#minuteWheel.cancelPendingSelection()
  }

  #recenterOpenWheels(): void {
    if (this.#destroyed || !this.#controller.isOpen) return
    this.#dayWheel.recenter()
    this.#monthWheel.recenter()
    this.#yearWheel.recenter()
    this.#hourWheel.recenter()
    this.#minuteWheel.recenter()
  }

  #setWheelsInteractive(interactive: boolean): void {
    this.#wheelsInteractive = interactive
    this.#dayWheel.setInteractive(interactive)
    this.#monthWheel.setInteractive(interactive)
    this.#yearWheel.setInteractive(interactive)
    this.#hourWheel.setInteractive(interactive)
    this.#minuteWheel.setInteractive(interactive)
  }

  #queuePopoverPosition(): void {
    if (this.#view.inline || this.#positionFramePending || !this.#controller.isOpen || this.#destroyed) return
    this.#positionFramePending = true
    const view = this.#document.defaultView
    let active = true
    const callback = (): void => {
      if (!active) return
      this.#positionFramePending = false
      this.#cancelPositionFrame = undefined
      this.#positionPopover()
    }
    if (view && typeof view.requestAnimationFrame === 'function') {
      const id = view.requestAnimationFrame(callback)
      this.#cancelPositionFrame = () => { active = false; view.cancelAnimationFrame(id) }
    } else {
      this.#cancelPositionFrame = () => { active = false }
      queueMicrotask(callback)
    }
  }

  #positionPopover(): void {
    if (!this.#controller.isOpen || this.#popover.hidden || this.#destroyed) return
    const window = this.#document.defaultView
    if (!window) return

    this.#resetPopoverPosition()
    const anchor = this.element.getBoundingClientRect()
    const popover = this.#popover.getBoundingClientRect()
    const gap = 7
    const viewportPadding = 8
    const placement = resolvePopoverVerticalPlacement({
      anchorTop: anchor.top,
      anchorBottom: anchor.bottom,
      popoverHeight: popover.height,
      viewportHeight: window.innerHeight,
      gap,
      viewportPadding,
    })

    if (placement.openAbove) {
      this.#popover.style.top = 'auto'
      this.#popover.style.bottom = 'calc(100% + 0.4rem)'
    }
    this.#popover.style.maxHeight = `${placement.maxHeight}px`

    const positioned = this.#popover.getBoundingClientRect()
    let shift = 0
    if (positioned.left < viewportPadding) shift += viewportPadding - positioned.left
    if (positioned.right > window.innerWidth - viewportPadding) {
      shift -= positioned.right - (window.innerWidth - viewportPadding)
    }
    if (shift !== 0) this.#popover.style.transform = `translateX(${shift}px)`
  }

  #resetPopoverPosition(): void {
    this.#popover.style.removeProperty('top')
    this.#popover.style.removeProperty('bottom')
    this.#popover.style.removeProperty('transform')
    this.#popover.style.removeProperty('max-height')
  }

  #handleTriggerClick = (): void => this.toggle()
  #handleClearClick = (event: MouseEvent): void => { if (!event.defaultPrevented) this.clear() }
  #handleNowClick = (event: MouseEvent): void => { if (!event.defaultPrevented) this.selectNow() }

  #handleKeydown = (event: KeyboardEvent): void => {
    if (shouldIgnoreKey(event) || this.#view.inline || event.key !== 'Escape' || !this.#controller.isOpen) return
    event.preventDefault()
    event.stopPropagation()
    this.close()
    queueMicrotask(() => {
      if (!this.#destroyed && !this.#controller.isOpen) this.#trigger.focus()
    })
  }

  #clearFocusCheck(): void {
    if (this.#focusCheckTimer !== undefined) clearTimeout(this.#focusCheckTimer)
    this.#focusCheckTimer = undefined
  }

  #scheduleFocusCheck(): void {
    this.#clearFocusCheck()
    this.#focusCheckTimer = setTimeout(() => {
      this.#focusCheckTimer = undefined
      if (
        this.#destroyed
        || !this.#controller.isOpen
        || this.#internalPointerId !== null
      ) {
        return
      }

      const active = activeElementFor(this.element)
      if (isNodeLike(active) && this.element.contains(active)) return
      this.close()
    }, 0)
  }

  #handleFocusOut = (): void => {
    if (!this.#view.inline && this.#controller.isOpen) this.#scheduleFocusCheck()
  }

  #handleDocumentPointerDown = (event: PointerEvent, inside: boolean): void => {
    if (this.#destroyed || !this.#controller.isOpen) return
    if (inside) {
      this.#internalPointerId = event.pointerId
      this.#clearFocusCheck()
      return
    }

    this.#internalPointerId = null
    this.#clearFocusCheck()
    this.close()
  }

  #handleDocumentPointerEnd = (event: PointerEvent): void => {
    if (this.#internalPointerId !== event.pointerId) return
    this.#internalPointerId = null
    this.#scheduleFocusCheck()
  }

  #handleViewportChange = (): void => this.#queuePopoverPosition()

  #attachDocumentPointer(): void {
    if (this.#documentListening) return
    this.#releasePointerDown = listenTreeEvent(this.element, 'pointerdown', this.#handleDocumentPointerDown)
    this.#document.addEventListener('pointerup', this.#handleDocumentPointerEnd, true)
    this.#document.addEventListener('pointercancel', this.#handleDocumentPointerEnd, true)
    this.#documentListening = true
  }

  #detachDocumentPointer(): void {
    this.#clearFocusCheck()
    this.#internalPointerId = null
    if (!this.#documentListening) return
    this.#releasePointerDown?.()
    this.#releasePointerDown = null
    this.#document.removeEventListener('pointerup', this.#handleDocumentPointerEnd, true)
    this.#document.removeEventListener('pointercancel', this.#handleDocumentPointerEnd, true)
    this.#documentListening = false
  }

  #attachViewportListeners(): void {
    const window = this.#document.defaultView
    if (!window || this.#viewportListening) return
    window.addEventListener('resize', this.#handleViewportChange, { passive: true })
    window.addEventListener('scroll', this.#handleViewportChange, { passive: true, capture: true })
    this.#releaseShadowScroll = listenShadowAncestorScroll(this.element, this.#handleViewportChange)
    this.#viewportListening = true
    this.#releaseAnchorResize = observePopoverAnchor(this.element, this.#handleViewportChange)
  }

  #detachViewportListeners(): void {
    this.#cancelPositionFrame?.()
    this.#cancelPositionFrame = undefined
    this.#positionFramePending = false
    this.#releaseAnchorResize?.()
    this.#releaseAnchorResize = undefined
    const window = this.#document.defaultView
    if (!window || !this.#viewportListening) return
    window.removeEventListener('resize', this.#handleViewportChange)
    window.removeEventListener('scroll', this.#handleViewportChange, true)
    this.#releaseShadowScroll?.()
    this.#releaseShadowScroll = null
    this.#viewportListening = false
  }
}

function resolveViewOptions(
  previous: ViewOptions | null,
  patch: Partial<DatePickerWidgetOptions>,
): ViewOptions {
  const formatValue = patch.formatValue !== undefined ? patch.formatValue : previous?.formatValue ?? null
  const formatMonth = patch.formatMonth !== undefined ? patch.formatMonth : previous?.formatMonth ?? null
  const onChange = patch.onChange !== undefined ? patch.onChange : previous?.onChange ?? null
  if (formatValue !== null && typeof formatValue !== 'function') throw new TypeError('formatValue must be a function or null')
  if (formatMonth !== null && typeof formatMonth !== 'function') throw new TypeError('formatMonth must be a function or null')
  if (onChange !== null && typeof onChange !== 'function') throw new TypeError('onChange must be a function or null')

  const locale = resolveLocale(patch.locale ?? previous?.locale ?? 'en-US')
  const monthDisplay = resolveMonthDisplay(patch.monthDisplay ?? previous?.monthDisplay ?? 'short')
  const precision = patch.precision ?? previous?.precision ?? 'day'
  if (precision !== 'day' && precision !== 'month' && precision !== 'year') throw new RangeError('Unknown date picker precision')

  return {
    inline: patch.inline ?? previous?.inline ?? false,
    timeOnly: patch.timeOnly ?? previous?.timeOnly ?? false,
    precision,
    visibleRows: normalizeVisibleItems(patch.visibleRows ?? previous?.visibleRows),
    locale,
    monthDisplay,
    formatMonth,
    placeholder: patch.placeholder ?? previous?.placeholder ?? 'Select date',
    clearable: patch.clearable ?? previous?.clearable ?? false,
    disabled: patch.disabled ?? previous?.disabled ?? false,
    loop: patch.loop ?? previous?.loop ?? false,
    showNow: patch.showNow ?? previous?.showNow ?? false,
    popoverAlign: resolvePopoverAlign(patch.popoverAlign ?? previous?.popoverAlign ?? 'start'),
    nowLabel: patch.nowLabel ?? previous?.nowLabel ?? 'Now',
    clearLabel: patch.clearLabel ?? previous?.clearLabel ?? 'Clear date',
    pickerLabel: patch.pickerLabel ?? previous?.pickerLabel ?? 'Date picker',
    dayLabel: patch.dayLabel ?? previous?.dayLabel ?? 'Day',
    monthLabel: patch.monthLabel ?? previous?.monthLabel ?? 'Month',
    yearLabel: patch.yearLabel ?? previous?.yearLabel ?? 'Year',
    hourLabel: patch.hourLabel ?? previous?.hourLabel ?? 'Hours',
    minuteLabel: patch.minuteLabel ?? previous?.minuteLabel ?? 'Minutes',
    invalid: patch.invalid ?? previous?.invalid ?? false,
    triggerId: patch.triggerId !== undefined ? patch.triggerId ?? undefined : previous?.triggerId,
    ariaLabel: patch.ariaLabel !== undefined ? patch.ariaLabel ?? undefined : previous?.ariaLabel,
    ariaLabelledby: patch.ariaLabelledby !== undefined ? patch.ariaLabelledby ?? undefined : previous?.ariaLabelledby,
    ariaDescribedby: patch.ariaDescribedby !== undefined ? patch.ariaDescribedby ?? undefined : previous?.ariaDescribedby,
    formatValue,
    onChange,
  }
}

function resolveMonthDisplay(value: unknown): MonthDisplay {
  if (value === 'long' || value === 'short' || value === 'narrow' || value === 'numeric' || value === '2-digit') return value
  throw new RangeError("monthDisplay must be 'long', 'short', 'narrow', 'numeric' or '2-digit'")
}

function resolvePopoverAlign(value: unknown): 'start' | 'end' {
  if (value === 'start' || value === 'end') return value
  throw new RangeError("popoverAlign must be 'start' or 'end'")
}

function resolveLocale(locale: string): string {
  try {
    new Intl.DateTimeFormat(locale)
    return locale
  }
  catch {
    throw new RangeError(`locale must be a valid Intl locale: ${locale}`)
  }
}

function monthWheelWidth(view: ViewOptions): string {
  if (view.formatMonth || view.monthDisplay === 'long') return 'var(--sdp-month-wheel-width, 7.5rem)'
  if (view.monthDisplay === 'numeric' || view.monthDisplay === '2-digit' || view.monthDisplay === 'narrow') {
    return 'var(--sdp-month-wheel-width, 3.5rem)'
  }
  return 'var(--sdp-month-wheel-width, 5.5rem)'
}

function formatCustomMonth(
  formatter: (month: number, locale: string) => string,
  month: number,
  locale: string,
): string {
  const label = formatter(month, locale)
  if (typeof label !== 'string') throw new TypeError('formatMonth must return a string')
  return label
}

function numberItems(
  values: readonly number[],
  label: (value: number) => string,
  numericLabel?: (value: number) => string,
): WheelItem[] {
  return values.map(value => ({
    value, label: label(value),
    ...(numericLabel ? { numericLabel: numericLabel(value) } : {}),
  }))
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function activeElementFor(element: Element): Element | null {
  const root = element.getRootNode?.()
  if (root && typeof root === 'object' && 'activeElement' in root) {
    const active = (root as Document | ShadowRoot).activeElement
    if (active) return active
  }
  return element.ownerDocument?.activeElement ?? null
}

function isElementHost(value: unknown): value is HTMLElement {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as HTMLElement
  const ownerDocument = candidate.ownerDocument
  const RealmHTMLElement = ownerDocument?.defaultView?.HTMLElement
  if (typeof RealmHTMLElement === 'function') return candidate instanceof RealmHTMLElement
  return typeof candidate.append === 'function'
    && typeof candidate.contains === 'function'
    && typeof candidate.dispatchEvent === 'function'
}

function isNodeLike(value: EventTarget | null): value is Node {
  return value !== null
    && typeof value === 'object'
    && typeof (value as Node).nodeType === 'number'
}

function setOptionalAttribute(element: Element, name: string, value: string | undefined): void {
  if (value === undefined) element.removeAttribute(name)
  else element.setAttribute(name, value)
}

function icon(document: Document, name: 'calendar' | 'clear' | 'clock'): HTMLSpanElement {
  const wrapper = document.createElement('span')
  wrapper.setAttribute('aria-hidden', 'true')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('focusable', 'false')

  const paths = name === 'calendar'
    ? [
        'M7 3v3M17 3v3M4.5 9.5h15M6 5h12a2 2 0 0 1 2 2v12H4V7a2 2 0 0 1 2-2Z',
        'M8 13h2M14 13h2M8 16.5h2M14 16.5h2',
      ]
    : name === 'clear'
      ? ['m7 7 10 10M17 7 7 17']
      : ['M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18', 'M12 7v5l3 2']

  for (const data of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', data)
    svg.append(path)
  }
  wrapper.append(svg)
  return wrapper
}

export { captureOptions as captureDateWidgetOptions }
