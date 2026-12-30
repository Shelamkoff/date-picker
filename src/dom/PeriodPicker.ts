import { shouldIgnoreKey } from './keyboard.js'
import { observeRetiringFocus } from './focus-ownership.js'
import { createMonthFormatter, createNumberFormatter } from '../core/format.js'
import { parsePeriodValue, type PeriodPrecision } from '../core/period.js'
import { DatePicker, type DatePickerWidgetOptions } from './DatePicker.js'
import { monthInterval, yearInterval } from '../core/calendar.js'
import { dispatchPickerChange, suppressPeriodEvent, wheelChangeDetail, type InternalPeriodEvents, type InternalWheelEvents } from './change-event.js'

export interface PeriodPickerOptions {
  readonly value?: string | null
  readonly precision?: PeriodPrecision
  readonly min?: string | null
  readonly max?: string | null
  readonly locale?: string
  readonly disabled?: boolean
  readonly readOnly?: boolean
  readonly clearable?: boolean
  readonly pickerLabel?: string
  readonly previousLabel?: string
  readonly nextLabel?: string
  readonly previousYearLabel?: string
  readonly nextYearLabel?: string
  readonly clearLabel?: string
  readonly loop?: boolean
  readonly visibleRows?: number
  readonly onChange?: (value: string | null, reason: 'select' | 'clear') => void
  readonly onSelect?: (value: string) => void
}

export interface PeriodPickerConfiguration extends PeriodPickerOptions {
  readonly view?: 'calendar' | 'wheel'
}

const yearText = (year: number) => String(year).padStart(4, '0')
const monthText = (year: number, month: number) => `${yearText(year)}-${String(month).padStart(2, '0')}`

const periodOptionKeys = [
  'value', 'precision', 'min', 'max', 'locale', 'disabled', 'readOnly', 'clearable',
  'pickerLabel', 'previousLabel', 'nextLabel', 'previousYearLabel', 'nextYearLabel',
  'clearLabel', 'loop', 'visibleRows', 'onChange', 'onSelect',
] as const satisfies readonly (keyof PeriodPickerOptions)[]

// A structural option can be supplied by an inherited or self-removing getter.
// Capture its value before validating or mutating either widget.
function captureOptions(options: PeriodPickerOptions & InternalPeriodEvents): PeriodPickerOptions & InternalPeriodEvents {
  const snapshot: PeriodPickerOptions & InternalPeriodEvents = {}
  for (const key of periodOptionKeys) {
    if (key in options) Object.assign(snapshot, { [key]: options[key] })
  }
  if (suppressPeriodEvent in options) Object.assign(snapshot, { [suppressPeriodEvent]: options[suppressPeriodEvent] })
  return snapshot
}

function resolve(options: PeriodPickerOptions) {
  const precision = options.precision ?? 'month'
  if (precision !== 'month' && precision !== 'year') throw new RangeError('Unknown period precision')
  const min = options.min == null ? null : parsePeriodValue(options.min, precision)
  const max = options.max == null ? null : parsePeriodValue(options.max, precision)
  if ((options.min != null && !min) || (options.max != null && !max) || (min && max && min > max)) throw new RangeError('Invalid period bounds')
  const locale = new Intl.Locale(options.locale ?? 'en-US').toString()
  // Resolve formatters before a new configuration can replace valid state.
  createMonthFormatter(locale, 'long')
  createNumberFormatter(locale, 1, false)
  if (options.onChange != null && typeof options.onChange !== 'function') throw new TypeError('onChange must be a function')
  if (options.onSelect != null && typeof options.onSelect !== 'function') throw new TypeError('onSelect must be a function')
  return { ...options, precision, min, max, locale }
}

type ResolvedPeriodOptions = ReturnType<typeof resolve>

function available(value: string, options: ResolvedPeriodOptions): boolean {
  return (!options.min || value >= options.min) && (!options.max || value <= options.max)
}

function validatePeriod(value: string | null, options: ResolvedPeriodOptions): string | null {
  if (value === null) return null
  const parsed = parsePeriodValue(value, options.precision)
  if (!parsed || !available(parsed, options)) throw new RangeError('Invalid or unavailable period')
  return parsed
}

function updatedValue(current: string | null, patch: Partial<PeriodPickerOptions>, options: ResolvedPeriodOptions): string | null {
  const { value } = patch
  if (value !== undefined) return validatePeriod(value, options)
  return current && parsePeriodValue(current, options.precision) && available(current, options) ? current : null
}

// Match the other picker adapters: only the latest successful mutation
// may apply a structural patch after a getter has reentered the widget.
class PeriodMutation {
  #revision = 0

  owns(revision: number): boolean { return revision === this.#revision }
  invalidate(): void { this.#revision++ }

  run<T>(action: (revision: number) => T): T {
    const previous = this.#revision
    const revision = ++this.#revision
    try { return action(revision) }
    catch (error) {
      if (this.owns(revision)) this.#revision = previous
      throw error
    }
  }
}

export class PeriodPicker {
  readonly element: HTMLDivElement
  readonly #document: Document
  readonly #host: HTMLElement
  readonly #emitDomChange: boolean
  readonly #events: AbortController
  readonly #grid: HTMLDivElement
  readonly #title: HTMLSpanElement
  readonly #yearToggle: HTMLButtonElement
  readonly #previous: HTMLButtonElement
  readonly #next: HTMLButtonElement
  readonly #clear: HTMLButtonElement
  #options: ReturnType<typeof resolve>
  #value: string | null = null
  #year: number
  #yearPage: number | null = null
  #destroyed = false
  #renderRevision = 0
  readonly #mutation = new PeriodMutation()

  constructor(host: HTMLElement, options: PeriodPickerOptions = {}) {
    const captured = captureOptions(options)
    this.#host = host
    this.#emitDomChange = !captured[suppressPeriodEvent]
    this.#document = host.ownerDocument
    this.#events = new (this.#document.defaultView?.AbortController ?? AbortController)()
    this.#options = resolve(captured)
    this.#year = this.#clampYear(new Date().getFullYear())
    this.#value = this.#validate(captured.value ?? null)
    if (this.#value) this.#year = Number(this.#value.slice(0, 4))

    const root = this.#document.createElement('div')
    root.className = 'sdp-datepicker sdp-period'
    root.setAttribute('role', 'group')
    this.element = root
    const header = this.#document.createElement('div')
    header.className = 'sdp-calendar__header'
    this.#previous = this.#button('sdp-calendar__nav sdp-calendar__nav--previous', '', () => this.#navigate(-1))
    this.#next = this.#button('sdp-calendar__nav sdp-calendar__nav--next', '', () => this.#navigate(1))
    this.#title = this.#document.createElement('span')
    this.#title.className = 'sdp-calendar__title'
    this.#title.setAttribute('aria-live', 'polite')
    this.#yearToggle = this.#button('sdp-calendar__caption', '', () => {
      if (!this.backToMonths()) {
        this.#yearPage = this.#year
        this.#render(undefined, 'grid')
      }
    })
    header.append(this.#previous, this.#title, this.#yearToggle, this.#next)
    this.#grid = this.#document.createElement('div')
    this.#grid.className = 'sdp-period__grid'
    this.#grid.addEventListener('keydown', this.#onKey, { signal: this.#events.signal })
    this.#grid.addEventListener('click', this.#onSelect, { signal: this.#events.signal })
    this.#clear = this.#button('sdp-calendar__action sdp-period__clear', '', event => { if (!event.defaultPrevented) this.#commit(null, 'clear') })
    root.append(header, this.#grid, this.#clear)
    root.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || shouldIgnoreKey(event) || !this.backToMonths()) return
      event.preventDefault()
      event.stopPropagation()
    }, { signal: this.#events.signal })
    this.#render()
    host.append(root)
  }

  get value(): string | null { return this.#value }
  setValue(value: string | null): void {
    this.#assertAlive()
    this.#mutation.run(() => {
      const next = this.#validate(value)
      if (next === this.#value) return
      this.#value = next
      if (next) {
        this.#year = Number(next.slice(0, 4))
        this.#yearPage = null
      }
      this.#render()
    })
  }

  update(options: Partial<PeriodPickerOptions>): void {
    this.#assertAlive()
    this.#mutation.run(revision => {
      const patch = captureOptions(options)
      if (!this.#mutation.owns(revision)) return
      const previous = this.#options
      const previousValue = this.#value
      const previousYear = this.#year, previousPage = this.#yearPage
      const next = resolve({ ...previous, ...patch })
      const value = updatedValue(previousValue, patch, next)
      this.#options = next
      this.#value = value
      try {
        if (previous.precision !== next.precision || previousValue !== value) this.#yearPage = null
        else if (this.#yearPage !== null) this.#yearPage = this.#clampYear(this.#yearPage)
        this.#year = value && previousValue !== value ? Number(value.slice(0, 4)) : this.#clampYear(this.#year)
        this.#render()
      } catch (error) {
        if (this.#mutation.owns(revision)) {
          this.#options = previous; this.#value = previousValue; this.#year = previousYear; this.#yearPage = previousPage
          this.#render()
        }
        throw error
      }
    })
  }

  focus(): void {
    this.#assertAlive()
    const target = this.#grid.querySelector<HTMLButtonElement>('[tabindex="0"]')
      ?? (!this.#previous.disabled ? this.#previous : !this.#next.disabled ? this.#next : null)
    target?.focus({ preventScroll: true })
  }
  backToMonths(): boolean {
    if (this.#destroyed || this.#yearPage === null) return false
    this.#yearPage = null
    this.#render(undefined, 'caption')
    return true
  }
  destroy(): void {
    if (this.#destroyed) return
    this.#mutation.invalidate()
    this.#destroyed = true
    this.#events.abort(); this.element.remove()
  }

  #assertAlive(): void { if (this.#destroyed) throw new Error('PeriodPicker has been destroyed') }

  #button(className: string, label: string, action?: (event: MouseEvent) => void): HTMLButtonElement {
    const button = this.#document.createElement('button')
    button.type = 'button'
    button.className = className
    button.textContent = label
    if (action) button.addEventListener('click', action, { signal: this.#events.signal })
    return button
  }

  #clampYear(year: number): number {
    return Math.max(Number(this.#options.min?.slice(0, 4) ?? 1), Math.min(Number(this.#options.max?.slice(0, 4) ?? 9999), year))
  }

  #available(value: string): boolean {
    return available(value, this.#options)
  }

  #validate(value: string | null): string | null {
    return validatePeriod(value, this.#options)
  }

  #commit(value: string | null, reason: 'select' | 'clear'): void {
    if (this.#destroyed || this.#options.disabled || this.#options.readOnly) return
    const { onChange, onSelect } = this.#options
    if (value !== this.#value) {
      this.setValue(value)
      onChange?.(value, reason)
      if (this.#emitDomChange) dispatchPickerChange(this.#host, { value, reason })
    }
    if (!this.#destroyed && value !== null && reason === 'select') onSelect?.(value)
  }

  get #monthView(): boolean { return this.#options.precision === 'month' && this.#yearPage === null }

  #navigate(direction: -1 | 1): void {
    const step = this.#monthView ? 1 : 12
    const base = this.#monthView ? this.#year : this.#firstYear()
    const year = this.#clampYear(base + direction * step)
    if (year === (this.#yearPage ?? this.#year)) return
    if (this.#yearPage === null) this.#year = year
    else this.#yearPage = year
    this.#render(direction)
  }

  #firstYear(): number { return Math.floor(((this.#yearPage ?? this.#year) - 1) / 12) * 12 + 1 }

  #render(direction?: -1 | 1, destination?: 'grid' | 'caption'): void {
    const revision = ++this.#renderRevision
    const { precision, locale, disabled, readOnly } = this.#options
    const monthMode = this.#monthView
    const choosingYear = this.#yearPage !== null
    const root = this.element.getRootNode()
    const activeElement = () => 'activeElement' in root
      ? (root as Document | ShadowRoot).activeElement ?? this.#document.activeElement : this.#document.activeElement
    const focused = activeElement()
    const active = this.#grid.contains(focused) ? (focused as HTMLButtonElement).value : null
    const months = createMonthFormatter(locale, 'long')
    const years = createNumberFormatter(locale, 1, false)
    const first = monthMode ? this.#year : this.#firstYear()
    const last = monthMode ? this.#year : Math.min(9999, first + 11)
    this.element.setAttribute('aria-label', this.#options.pickerLabel ?? (precision === 'month' ? 'Choose month' : 'Choose year'))
    const title = monthMode ? years(first) : `${years(first)} – ${years(last)}`
    this.#title.hidden = precision === 'month'
    this.#title.textContent = title
    const retiringCaption = precision === 'year' && focused === this.#yearToggle
    const retiringClear = focused === this.#clear && (!this.#options.clearable || readOnly || !this.#value)
    const controlRetirement = !disabled && (retiringCaption || retiringClear)
      ? observeRetiringFocus(this.element, focused) : null
    try {
      this.#yearToggle.hidden = precision === 'year'
      if (this.#destroyed || revision !== this.#renderRevision) return
      // Native blur can be deferred until layout when the caption is hidden.
      // Give the host its normal opportunity to transfer focus before fallback.
      if (retiringCaption && controlRetirement && this.#document.hasFocus() && activeElement() === this.#yearToggle) this.#yearToggle.blur()
      if (this.#destroyed || revision !== this.#renderRevision) return
      this.#yearToggle.disabled = Boolean(disabled)
      if (this.#destroyed || revision !== this.#renderRevision) return
      this.#yearToggle.textContent = title
      this.#yearToggle.setAttribute('aria-expanded', String(choosingYear))
      this.#previous.setAttribute('aria-label', monthMode ? this.#options.previousYearLabel ?? this.#options.previousLabel ?? 'Previous year' : this.#options.previousLabel ?? 'Previous years')
      this.#next.setAttribute('aria-label', monthMode ? this.#options.nextYearLabel ?? this.#options.nextLabel ?? 'Next year' : this.#options.nextLabel ?? 'Next years')
      this.#previous.disabled = Boolean(disabled || this.#clampYear(first - 1) >= first)
      if (this.#destroyed || revision !== this.#renderRevision) return
      this.#next.disabled = Boolean(disabled || this.#clampYear(last + 1) <= last)
      if (this.#destroyed || revision !== this.#renderRevision) return
      this.#clear.hidden = !this.#options.clearable
      if (this.#destroyed || revision !== this.#renderRevision) return
      this.#clear.disabled = Boolean(disabled || readOnly || !this.#value)
      if (this.#destroyed || revision !== this.#renderRevision) return
      if (retiringClear && controlRetirement && this.#document.hasFocus() && activeElement() === this.#clear) this.#clear.blur()
      if (this.#destroyed || revision !== this.#renderRevision) return
      this.#clear.textContent = this.#options.clearLabel ?? 'Clear'
      const today = new Date()
      const current = monthMode ? monthText(today.getFullYear(), today.getMonth() + 1) : yearText(today.getFullYear())
      const viewed = choosingYear ? yearText(this.#year) : this.#value
      const buttons = Array.from({ length: monthMode ? 12 : last - first + 1 }, (_, index) => {
        const value = monthMode ? monthText(first, index + 1) : yearText(first + index)
        const button = this.#button('sdp-period__cell', monthMode ? months(index + 1) : years(first + index))
        button.value = value
        button.tabIndex = -1
        button.disabled = Boolean(disabled || (choosingYear ? this.#clampYear(first + index) !== first + index : !this.#available(value)))
        button.setAttribute('aria-pressed', String(value === viewed))
        if (value === current) button.setAttribute('aria-current', 'date')
        if (readOnly && !choosingYear) button.setAttribute('aria-disabled', 'true')
        return button
      })
      const focusable = buttons.find(button => !button.disabled && button.value === (active ?? viewed ?? current)) ?? buttons.find(button => !button.disabled)
      if (focusable) focusable.tabIndex = 0
      if (direction) this.#grid.dataset.direction = direction === 1 ? 'next' : 'previous'
      else delete this.#grid.dataset.direction
      const retiring = active ? observeRetiringFocus(this.#grid, focused) : null
      let restore = false
      try {
        this.#grid.replaceChildren(...buttons)
        restore = retiring?.lost() ?? false
      } finally { retiring?.release() }
      // A blur handler may already have moved focus or rebuilt this view.
      if (this.#destroyed || revision !== this.#renderRevision || (active && !restore)) return
      if (destination === 'caption') this.#yearToggle.focus({ preventScroll: true })
      else if (destination === 'grid') this.focus()
      else if (restore) focusable?.focus({ preventScroll: true })
      else if (controlRetirement?.lost()) this.focus()
      // The active navigation arrow can retire when the final page is shown.
      // Preserve native focus within the current period rather than blurring
      // an enclosing calendar popup or overriding a host's new focus target.
      else if (!disabled && ((focused === this.#previous && this.#previous.disabled)
        || (focused === this.#next && this.#next.disabled))) {
        const current = activeElement()
        if (!current || current === focused || current === this.#document.body) this.focus()
      }
    } finally { controlRetirement?.release() }
  }

  #onSelect = (event: MouseEvent): void => {
    if (event.defaultPrevented) return
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('button')
    if (!button || button.disabled) return
    if (this.#yearPage !== null) {
      this.#year = Number(button.value)
      this.#yearPage = null
      this.#render(undefined, 'grid')
      return
    }
    this.#commit(button.value, 'select')
  }

  #onKey = (event: KeyboardEvent): void => {
    if (shouldIgnoreKey(event)) return
    const buttons = [...this.#grid.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault()
      const direction = event.key === 'PageUp' ? -1 : 1
      if (!(direction < 0 ? this.#previous : this.#next).disabled) this.#navigate(direction)
      return
    }
    const rtl = this.#document.defaultView?.getComputedStyle(this.#grid).direction === 'rtl'
    const steps = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1, ArrowDown: 3, ArrowUp: -3 } as const
    const step = steps[event.key as keyof typeof steps]
    if (step === undefined && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    let next = event.key === 'Home' ? buttons.find(button => !button.disabled) : event.key === 'End' ? [...buttons].reverse().find(button => !button.disabled) : undefined
    if (step !== undefined) {
      for (let target = index + step; target >= 0 && target < buttons.length; target += step) {
        const candidate = buttons[target]
        if (candidate && !candidate.disabled) { next = candidate; break }
      }
    }
    if (!next) return
    for (const button of buttons) button.tabIndex = button === next ? 0 : -1
    next.focus({ preventScroll: true })
  }
}

function dateForPeriod(value: string, precision: PeriodPrecision, upper = false): Date {
  const parsed = parsePeriodValue(value, precision)
  if (!parsed) throw new RangeError('Invalid period')
  const year = Number(parsed.slice(0, 4))
  const interval = precision === 'month' ? monthInterval(year, Number(parsed.slice(5)), false) : yearInterval(year, false)
  if (!interval) throw new RangeError('Period has no representable civil day')
  return interval[upper ? 1 : 0]
}

function wheelOptions(config: ResolvedPeriodOptions): DatePickerWidgetOptions {
  return {
    inline: true, precision: config.precision, locale: config.locale,
    ...(config.visibleRows !== undefined ? { visibleRows: config.visibleRows } : {}),
    disabled: Boolean(config.disabled || config.readOnly), clearable: config.clearable ?? false, loop: config.loop ?? false,
    minDate: dateForPeriod(config.min ?? (config.precision === 'month' ? '0001-01' : '0001'), config.precision),
    maxDate: dateForPeriod(config.max ?? (config.precision === 'month' ? '9999-12' : '9999'), config.precision, true),
    ...(config.pickerLabel ? { pickerLabel: config.pickerLabel } : {}),
    ...(config.clearLabel ? { clearLabel: config.clearLabel } : {}),
  }
}

function periodFromDate(value: Date, precision: PeriodPrecision) {
  return precision === 'month' ? monthText(value.getFullYear(), value.getMonth() + 1) : yearText(value.getFullYear())
}

export class PeriodWheelPicker {
  readonly #host: HTMLElement
  #widget: DatePicker
  #options: ResolvedPeriodOptions
  #value: string | null
  #destroyed = false
  readonly #mutation = new PeriodMutation()

  constructor(host: HTMLElement, options: PeriodPickerOptions = {}) {
    const captured = captureOptions(options)
    this.#host = host
    this.#options = resolve(captured)
    this.#value = validatePeriod(captured.value ?? null, this.#options)
    this.#widget = new DatePicker(host, this.#configuration(this.#options, this.#value))
  }

  #configuration(options: ResolvedPeriodOptions, value: string | null): DatePickerWidgetOptions & InternalWheelEvents {
    return {
      ...wheelOptions(options),
      value: value === null ? null : dateForPeriod(value, options.precision),
      [wheelChangeDetail]: selected => {
        const next = selected ? periodFromDate(selected, options.precision) : null
        return this.#value === next ? null : { value: next, reason: next ? 'select' : 'clear' }
      },
      onChange: selected => {
        if (this.#destroyed) return
        const next = selected ? periodFromDate(selected, options.precision) : null
        if (this.#value === next) return
        this.#mutation.invalidate()
        this.#value = next
        const { onChange, onSelect } = options
        onChange?.(next, next ? 'select' : 'clear')
        if (!this.#destroyed && next) onSelect?.(next)
      },
    }
  }

  get element(): HTMLDivElement { return this.#widget.element }
  get value(): string | null { return this.#value }

  setValue(value: string | null): void {
    this.#assertAlive()
    this.#mutation.run(revision => {
      const next = validatePeriod(value, this.#options)
      this.#widget.setValue(next === null ? null : dateForPeriod(next, this.#options.precision))
      if (this.#mutation.owns(revision)) this.#value = next
    })
  }

  update(options: Partial<PeriodPickerOptions>): void {
    this.#assertAlive()
    this.#mutation.run(revision => {
      const patch = captureOptions(options)
      if (!this.#mutation.owns(revision)) return
      const next = resolve({ ...this.#options, ...patch })
      const value = updatedValue(this.#value, patch, next)
      const configuration = this.#configuration(next, value)
      if (next.precision !== this.#options.precision) {
        // The date widget's precision is construction-only. Build the new view
        // before releasing the old one; preserve the host and current focus.
        const old = this.#widget
        const root = old.element.getRootNode()
        const focused = 'activeElement' in root ? (root as Document | ShadowRoot).activeElement : old.element.ownerDocument.activeElement
        const focus = old.element.contains(focused) && !next.disabled && !next.readOnly
          ? observeRetiringFocus(old.element, focused) : null
        let widget: DatePicker
        let lost = false
        try {
          widget = new DatePicker(this.#host, configuration)
          this.#widget = widget
          this.#options = next; this.#value = value
          old.destroy()
          lost = focus?.lost() ?? false
        } finally { focus?.release() }
        // Removing the old wheel may synchronously transfer focus or retire
        // this replacement through a host blur listener.
        if (lost && !this.#destroyed && this.#widget === widget && !this.#options.disabled && !this.#options.readOnly) widget.focus()
      } else {
        this.#widget.update(configuration)
        if (this.#mutation.owns(revision)) { this.#options = next; this.#value = value }
      }
    })
  }

  focus(): void { this.#assertAlive(); this.#widget.focus() }
  destroy(): void { if (this.#destroyed) return; this.#mutation.invalidate(); this.#destroyed = true; this.#widget.destroy() }
  #assertAlive(): void { if (this.#destroyed) throw new Error('PeriodPicker has been destroyed') }
}

export function createPeriodPicker(host: HTMLElement, options: PeriodPickerConfiguration = {}): PeriodPicker | PeriodWheelPicker {
  const { view } = options
  if (view !== undefined && view !== 'calendar' && view !== 'wheel') throw new RangeError('Unknown period view')
  return view === 'wheel' ? new PeriodWheelPicker(host, options) : new PeriodPicker(host, options)
}

export { captureOptions as capturePeriodWidgetOptions }
