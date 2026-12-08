import { createMonthFormatter, createNumberFormatter } from '../core/format.js'
import { parsePeriodValue, type PeriodPrecision } from '../core/period.js'
import { DatePicker, type DatePickerWidgetOptions } from './DatePicker.js'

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

function resolve(options: PeriodPickerOptions) {
  const precision = options.precision ?? 'month'
  const min = options.min ? parsePeriodValue(options.min, precision) : null
  const max = options.max ? parsePeriodValue(options.max, precision) : null
  if ((options.min && !min) || (options.max && !max) || (min && max && min > max)) throw new RangeError('Invalid period bounds')
  return { ...options, precision, min, max, locale: options.locale ?? 'en-US' }
}

export class PeriodPicker {
  readonly element: HTMLDivElement
  readonly #document: Document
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

  constructor(host: HTMLElement, options: PeriodPickerOptions = {}) {
    this.#document = host.ownerDocument
    this.#events = new (this.#document.defaultView?.AbortController ?? AbortController)()
    this.#options = resolve(options)
    this.#year = this.#clampYear(new Date().getFullYear())
    this.#value = this.#validate(options.value ?? null)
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
        this.#render()
        this.focus()
      }
    })
    header.append(this.#previous, this.#title, this.#yearToggle, this.#next)
    this.#grid = this.#document.createElement('div')
    this.#grid.className = 'sdp-period__grid'
    this.#grid.addEventListener('keydown', this.#onKey, { signal: this.#events.signal })
    this.#grid.addEventListener('click', this.#onSelect, { signal: this.#events.signal })
    this.#clear = this.#button('sdp-calendar__action sdp-period__clear', '', () => this.#commit(null, 'clear'))
    root.append(header, this.#grid, this.#clear)
    root.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !this.backToMonths()) return
      event.preventDefault()
      event.stopPropagation()
    }, { signal: this.#events.signal })
    this.#render()
    host.append(root)
  }

  get value(): string | null { return this.#value }
  setValue(value: string | null): void {
    const next = this.#validate(value)
    if (next === this.#value) return
    this.#value = next
    if (next) {
      this.#year = Number(next.slice(0, 4))
      this.#yearPage = null
    }
    this.#render()
  }

  update(options: Partial<PeriodPickerOptions>): void {
    const previous = this.#options
    const previousValue = this.#value
    const next = resolve({ ...previous, ...options })
    this.#options = next
    try {
      if (options.value !== undefined) this.#value = this.#validate(options.value)
      else if (this.#value && (!parsePeriodValue(this.#value, next.precision) || !this.#available(this.#value))) this.#value = null
    } catch (error) { this.#options = previous; throw error }
    if (previous.precision !== next.precision || previousValue !== this.#value) this.#yearPage = null
    else if (this.#yearPage !== null) this.#yearPage = this.#clampYear(this.#yearPage)
    this.#year = this.#value && previousValue !== this.#value ? Number(this.#value.slice(0, 4)) : this.#clampYear(this.#year)
    this.#render()
  }

  focus(): void { this.#grid.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus({ preventScroll: true }) }
  backToMonths(): boolean {
    if (this.#yearPage === null) return false
    this.#yearPage = null
    this.#render()
    this.#yearToggle.focus({ preventScroll: true })
    return true
  }
  destroy(): void { this.#events.abort(); this.element.remove() }

  #button(className: string, label: string, action?: () => void): HTMLButtonElement {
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
    return (!this.#options.min || value >= this.#options.min) && (!this.#options.max || value <= this.#options.max)
  }

  #validate(value: string | null): string | null {
    if (value === null) return null
    const parsed = parsePeriodValue(value, this.#options.precision)
    if (!parsed || !this.#available(parsed)) throw new RangeError('Invalid or unavailable period')
    return parsed
  }

  #commit(value: string | null, reason: 'select' | 'clear'): void {
    if (this.#options.disabled || this.#options.readOnly) return
    if (value !== this.#value) {
      this.setValue(value)
      this.#options.onChange?.(value, reason)
    }
    if (value !== null && reason === 'select') this.#options.onSelect?.(value)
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

  #render(direction?: -1 | 1): void {
    const { precision, locale, disabled, readOnly } = this.#options
    const monthMode = this.#monthView
    const choosingYear = this.#yearPage !== null
    const active = this.#grid.contains(this.#document.activeElement) ? (this.#document.activeElement as HTMLButtonElement).value : null
    const months = createMonthFormatter(locale, 'long')
    const years = createNumberFormatter(locale, 1, false)
    const first = monthMode ? this.#year : this.#firstYear()
    const last = monthMode ? this.#year : Math.min(9999, first + 11)
    this.element.setAttribute('aria-label', this.#options.pickerLabel ?? (precision === 'month' ? 'Choose month' : 'Choose year'))
    const title = monthMode ? years(first) : `${years(first)} – ${years(last)}`
    this.#title.hidden = precision === 'month'
    this.#title.textContent = title
    this.#yearToggle.hidden = precision === 'year'
    this.#yearToggle.disabled = Boolean(disabled)
    this.#yearToggle.textContent = title
    this.#yearToggle.setAttribute('aria-expanded', String(choosingYear))
    this.#previous.setAttribute('aria-label', monthMode ? this.#options.previousYearLabel ?? this.#options.previousLabel ?? 'Previous year' : this.#options.previousLabel ?? 'Previous years')
    this.#next.setAttribute('aria-label', monthMode ? this.#options.nextYearLabel ?? this.#options.nextLabel ?? 'Next year' : this.#options.nextLabel ?? 'Next years')
    this.#previous.disabled = Boolean(disabled || this.#clampYear(first - 1) >= first)
    this.#next.disabled = Boolean(disabled || this.#clampYear(last + 1) <= last)
    this.#clear.hidden = !this.#options.clearable
    this.#clear.disabled = Boolean(disabled || readOnly || !this.#value)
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
    this.#grid.replaceChildren(...buttons)
    if (active) focusable?.focus({ preventScroll: true })
  }

  #onSelect = (event: MouseEvent): void => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('button')
    if (!button || button.disabled) return
    if (this.#yearPage !== null) {
      this.#year = Number(button.value)
      this.#yearPage = null
      this.#render()
      this.focus()
      return
    }
    this.#commit(button.value, 'select')
  }

  #onKey = (event: KeyboardEvent): void => {
    const buttons = [...this.#grid.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault()
      const direction = event.key === 'PageUp' ? -1 : 1
      if (!(direction < 0 ? this.#previous : this.#next).disabled) this.#navigate(direction)
      return
    }
    const steps = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 } as const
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
  const date = new Date(0)
  const year = Number(parsed.slice(0, 4))
  const month = precision === 'month' ? Number(parsed.slice(5)) : upper ? 12 : 1
  date.setFullYear(year, upper ? month : month - 1, upper ? 0 : 1)
  date.setHours(12, 0, 0, 0)
  return date
}

function wheelOptions(options: PeriodPickerOptions): DatePickerWidgetOptions {
  const config = resolve(options)
  return {
    inline: true, precision: config.precision, locale: config.locale,
    ...(config.visibleRows !== undefined ? { visibleRows: config.visibleRows } : {}),
    disabled: Boolean(config.disabled || config.readOnly), clearable: config.clearable ?? false, loop: config.loop ?? false,
    minDate: config.min ? dateForPeriod(config.min, config.precision) : null,
    maxDate: config.max ? dateForPeriod(config.max, config.precision, true) : null,
    ...(config.pickerLabel ? { pickerLabel: config.pickerLabel } : {}),
    ...(config.clearLabel ? { clearLabel: config.clearLabel } : {}),
    onChange: value => config.onChange?.(value ? periodFromDate(value, config.precision) : null, value ? 'select' : 'clear'),
  }
}

function periodFromDate(value: Date, precision: PeriodPrecision) {
  return precision === 'month' ? monthText(value.getFullYear(), value.getMonth() + 1) : yearText(value.getFullYear())
}

export class PeriodWheelPicker {
  readonly #widget: DatePicker
  #options: PeriodPickerOptions
  constructor(host: HTMLElement, options: PeriodPickerOptions = {}) {
    this.#options = options
    this.#widget = new DatePicker(host, { ...wheelOptions(options), value: options.value ? dateForPeriod(options.value, options.precision ?? 'month') : null })
  }
  get element(): HTMLDivElement { return this.#widget.element }
  get value(): string | null {
    const value = this.#widget.value
    return value ? periodFromDate(value, this.#options.precision ?? 'month') : null
  }
  setValue(value: string | null): void { this.#widget.setValue(value === null ? null : dateForPeriod(value, this.#options.precision ?? 'month')) }
  update(options: Partial<PeriodPickerOptions>): void {
    const next = { ...this.#options, ...options }
    this.#widget.update({ ...wheelOptions(next), ...(options.value !== undefined ? { value: options.value === null ? null : dateForPeriod(options.value, next.precision ?? 'month') } : {}) })
    this.#options = next
  }
  focus(): void { this.#widget.focus() }
  destroy(): void { this.#widget.destroy() }
}

export function createPeriodPicker(host: HTMLElement, options: PeriodPickerConfiguration = {}): PeriodPicker | PeriodWheelPicker {
  return options.view === 'wheel' ? new PeriodWheelPicker(host, options) : new PeriodPicker(host, options)
}
