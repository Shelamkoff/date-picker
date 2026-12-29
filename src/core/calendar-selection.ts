import { ListenerQueue } from './notification-queue.js'
import { currentTimeZoneState } from './time-zone.js'
import { civilDayExists, cloneDate, dayInterval, daysInMonth, isValidDate } from './calendar.js'

export type CalendarSelectionMode = 'single' | 'range' | 'multiple'
export interface CalendarRange { readonly start: Date | null; readonly end: Date | null }
export type CalendarSelectionValue = Date | null | CalendarRange | readonly Date[]
export type CalendarChangeReason = 'select' | 'today' | 'clear'

export interface CalendarSelectionOptions {
  readonly mode?: CalendarSelectionMode
  readonly minDate?: Date | null
  readonly maxDate?: Date | null
  readonly disabledDate?: ((date: Date) => boolean) | null
  readonly maxSelections?: number | null
  readonly minRangeDays?: number
  readonly maxRangeDays?: number | null
  /** Maximum inclusive span evaluated synchronously, including previews. */
  readonly rangeValidationBudget?: number | null
  readonly weekStartsOn?: number
  readonly fixedWeeks?: boolean
  readonly now?: (() => Date) | null
}

export interface CalendarDay {
  readonly date: Date | null
  readonly year: number
  readonly month: number
  readonly day: number
  readonly outside: boolean
  readonly disabled: boolean
  readonly today: boolean
  readonly selected: boolean
  readonly rangeStart: boolean
  readonly rangeEnd: boolean
  readonly inRange: boolean
  readonly preview: boolean
}
export interface CalendarMonth {
  readonly year: number
  readonly month: number
  readonly weekStartsOn: number
  readonly days: readonly CalendarDay[]
}
export type CalendarSelectionEvent =
  | { readonly type: 'change'; readonly reason: CalendarChangeReason; readonly value: CalendarSelectionValue }
  | { readonly type: 'state'; readonly reason: 'navigate' | 'hover' | 'options' | 'external' }
export type CalendarSelectionListener = (event: CalendarSelectionEvent) => void

/** Day ordinal in the proleptic Gregorian calendar, independent of host timezone and DST. */
export function civilDayNumber(year: number, month: number, day: number): number {
  if (!Number.isSafeInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)
    || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError('Invalid civil date')
  }
  const y = year - (month <= 2 ? 1 : 0)
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const adjustedMonth = month + (month > 2 ? -3 : 9)
  const doy = Math.floor((153 * adjustedMonth + 2) / 5) + day - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  const eraDays = era * 146097
  const absoluteDay = eraDays + doe
  // Dates used by the picker stay on the number fast path. Exported civil
  // helpers also accept large years whose intermediate epoch shift can exceed
  // Number's precision while the final ordinal is still a safe integer.
  const ordinal = Number.isSafeInteger(eraDays) && Number.isSafeInteger(absoluteDay)
    ? absoluteDay - 719468
    : Number(BigInt(era) * 146097n + BigInt(doe) - 719468n)
  if (!Number.isSafeInteger(ordinal)) throw new RangeError('Civil day ordinal outside safe range')
  return ordinal
}

export function civilDayParts(ordinal: number): Readonly<{ year: number; month: number; day: number }> {
  if (!Number.isSafeInteger(ordinal)) throw new RangeError('Invalid civil day ordinal')
  const z = ordinal + 719468
  let era = Math.floor(z / 146097)
  let doe = z - era * 146097
  if (!Number.isSafeInteger(z)) {
    const exactDay = BigInt(ordinal) + 719468n
    const exactEra = (exactDay >= 0n ? exactDay : exactDay - 146096n) / 146097n
    era = Number(exactEra)
    doe = Number(exactDay - exactEra * 146097n)
  }
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  let year = yoe + era * 400
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1
  const month = mp + (mp < 10 ? 3 : -9)
  if (month <= 2) year += 1
  return { year, month, day }
}

/** Sunday = 0, Monday = 1, etc. */
export function civilWeekday(ordinal: number): number {
  return ((ordinal % 7 + 4) % 7 + 7) % 7
}

export function shiftCalendarMonth(year: number, month: number, delta: number): Readonly<{ year: number; month: number }> {
  if (!Number.isSafeInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || !Number.isSafeInteger(delta)) {
    throw new RangeError('Invalid calendar month')
  }
  const yearStart = year * 12
  const monthIndex = yearStart + (month - 1)
  const index = Number.isSafeInteger(yearStart) && Number.isSafeInteger(monthIndex)
    ? monthIndex + delta
    : Number(BigInt(year) * 12n + BigInt(month - 1) + BigInt(delta))
  if (!Number.isSafeInteger(index)) throw new RangeError('Calendar month outside safe range')
  const nextYear = Math.floor(index / 12)
  return { year: nextYear, month: index - nextYear * 12 + 1 }
}

function dayNumber(date: Date): number {
  return civilDayNumber(date.getFullYear(), date.getMonth() + 1, date.getDate())
}

function localDay(ordinal: number): Date | null {
  const { year, month, day } = civilDayParts(ordinal)
  const interval = dayInterval(year, month, day, false)
  return interval ? cloneDate(interval[0]) : null
}

function cloneValue(value: CalendarSelectionValue): CalendarSelectionValue {
  if (value === null) return null
  if (isValidDate(value)) return cloneDate(value)
  if (Array.isArray(value)) return value.map(cloneDate)
  const range = value as CalendarRange
  return { start: range.start ? cloneDate(range.start) : null, end: range.end ? cloneDate(range.end) : null }
}

function emptyValue(mode: CalendarSelectionMode): CalendarSelectionValue {
  return mode === 'multiple' ? [] : mode === 'range' ? { start: null, end: null } : null
}

function matches(a: CalendarSelectionValue, b: CalendarSelectionValue, mode: CalendarSelectionMode): boolean {
  if (mode === 'single') return a === null ? b === null : isValidDate(a) && isValidDate(b) && dayNumber(a) === dayNumber(b)
  if (mode === 'multiple') {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((date, index) => b[index] !== undefined && dayNumber(date) === dayNumber(b[index]))
  }
  const left = a as CalendarRange
  const right = b as CalendarRange
  return (left.start === null ? right.start === null : right.start !== null && dayNumber(left.start) === dayNumber(right.start))
    && (left.end === null ? right.end === null : right.end !== null && dayNumber(left.end) === dayNumber(right.end))
}

/** Internal signal for a selection rejected by updated constraints. */
export class UnavailableSelectionError extends RangeError {}

interface ResolvedOptions {
  readonly minDate: Date | null
  readonly maxDate: Date | null
  readonly disabledDate: ((date: Date) => boolean) | null
  readonly maxSelections: number | null
  readonly minRangeDays: number
  readonly maxRangeDays: number | null
  readonly rangeValidationBudget: number | null
  readonly weekStartsOn: number
  readonly fixedWeeks: boolean
  readonly now: () => Date
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive integer`)
  return value
}

function resolveOptions(input: CalendarSelectionOptions, previous?: ResolvedOptions): ResolvedOptions {
  // Read each supplied accessor once. Only undefined inherits an earlier
  // constraint, while null explicitly clears it.
  const {
    minDate: minimum = previous?.minDate ?? null,
    maxDate: maximum = previous?.maxDate ?? null,
  } = input
  if (minimum !== null && !isValidDate(minimum)) throw new RangeError('minDate must be a valid Date or null')
  if (maximum !== null && !isValidDate(maximum)) throw new RangeError('maxDate must be a valid Date or null')
  const minDate = minimum ? cloneDate(minimum) : null
  const maxDate = maximum ? cloneDate(maximum) : null
  if (minDate && maxDate && dayNumber(minDate) > dayNumber(maxDate)) throw new RangeError('minDate is after maxDate')
  const { disabledDate = previous?.disabledDate ?? null } = input
  if (disabledDate !== null && typeof disabledDate !== 'function') throw new TypeError('disabledDate must be a function or null')
  const { maxSelections = previous?.maxSelections ?? null } = input
  if (maxSelections !== null) positiveInteger(maxSelections, 'maxSelections')
  const minRangeDays = positiveInteger(input.minRangeDays ?? previous?.minRangeDays ?? 1, 'minRangeDays')
  const { maxRangeDays = previous?.maxRangeDays ?? null } = input
  if (maxRangeDays !== null && positiveInteger(maxRangeDays, 'maxRangeDays') < minRangeDays) {
    throw new RangeError('maxRangeDays must be at least minRangeDays')
  }
  const { rangeValidationBudget = previous?.rangeValidationBudget ?? null } = input
  if (rangeValidationBudget !== null) positiveInteger(rangeValidationBudget, 'rangeValidationBudget')
  const weekStartsOn = input.weekStartsOn ?? previous?.weekStartsOn ?? 1
  if (!Number.isInteger(weekStartsOn) || weekStartsOn < 0 || weekStartsOn > 6) throw new RangeError('weekStartsOn must be 0…6')
  const { now: clock = previous?.now } = input
  const now = clock ?? (() => new Date())
  if (typeof now !== 'function') throw new TypeError('now must be a function or null')
  return {
    minDate, maxDate,
    disabledDate, maxSelections, minRangeDays, maxRangeDays, rangeValidationBudget, weekStartsOn,
    fixedWeeks: input.fixedWeeks ?? previous?.fixedWeeks ?? false, now,
  }
}

/** Headless selection model; wheel-mode controller remains unchanged. */
export class CalendarSelectionController {
  readonly mode: CalendarSelectionMode
  #options: ResolvedOptions
  #value: CalendarSelectionValue
  #year: number
  #month: number
  #hoverDay: number | null = null
  readonly #notifications = new ListenerQueue<CalendarSelectionListener, CalendarSelectionEvent>((listener, pending) => {
    listener(pending.type === 'change' ? { ...pending, value: cloneValue(pending.value) } : { ...pending })
  })
  #timeZone = currentTimeZoneState().key
  #evaluating = false
  #validatedCivilRange: { zone: string; first: number; last: number } | null = null

  constructor(options: CalendarSelectionOptions = {}, value?: CalendarSelectionValue) {
    this.mode = options.mode ?? 'single'
    if (this.mode !== 'single' && this.mode !== 'range' && this.mode !== 'multiple') throw new RangeError('Unknown selection mode')
    this.#options = resolveOptions(options)
    const now = this.#readNow()
    this.#year = now.getFullYear()
    this.#month = now.getMonth() + 1
    this.#value = emptyValue(this.mode)
    if (value !== undefined) this.#value = this.#normalizeValue(value)
    const selected = this.#firstValue()
    if (selected) {
      this.#year = selected.getFullYear()
      this.#month = selected.getMonth() + 1
    }
    this.#clampViewToBounds()
    this.#setMonth(this.#year, this.#month)
  }

  #syncTimeZone(): void {
    const zone = currentTimeZoneState().key
    if (zone === this.#timeZone) return
    // Refresh structural constraints, but never execute an application predicate
    // just because a consumer read the value. update() explicitly rechecks it.
    this.#value = this.#revalidateValue(false)
    this.#hoverDay = null
    this.#timeZone = zone
  }

  get value(): CalendarSelectionValue {
    this.#syncTimeZone()
    return cloneValue(this.#value)
  }
  get year(): number { return this.#year }
  get month(): number { return this.#month }
  get weekStartsOn(): number { return this.#options.weekStartsOn }
  get isRangePending(): boolean {
    this.#syncTimeZone()
    if (this.mode !== 'range') return false
    const range = this.#value as CalendarRange
    return range.start !== null && range.end === null
  }

  subscribe(listener: CalendarSelectionListener): () => void {
    return this.#notifications.subscribe(listener)
  }

  #emit(event: CalendarSelectionEvent): void {
    if (this.#notifications.size === 0) return
    this.#notifications.publish(event)
  }

  #assertMutationAllowed(): void {
    if (this.#evaluating) throw new Error('Calendar callbacks must not mutate or recursively evaluate their controller')
  }

  #evaluate<T>(callback: () => T): T {
    this.#assertMutationAllowed()
    this.#evaluating = true
    try { return callback() }
    finally { this.#evaluating = false }
  }

  #isDisabled(date: Date): boolean {
    const predicate = this.#options.disabledDate
    return predicate ? Boolean(this.#evaluate(() => predicate(cloneDate(date)))) : false
  }

  #readNow(): Date {
    const now = this.#evaluate(this.#options.now)
    if (!isValidDate(now)) throw new RangeError('now() must return a valid Date')
    return cloneDate(now)
  }

  #firstValue(value: CalendarSelectionValue = this.#value): Date | null {
    if (this.mode === 'single') return value as Date | null
    if (this.mode === 'multiple') return (value as Date[])[0] ?? null
    return (value as CalendarRange).start
  }

  #selectable(ordinal: number, checkPredicate = true): Date | null {
    const { minDate, maxDate } = this.#options
    if (minDate && ordinal < dayNumber(minDate)) return null
    if (maxDate && ordinal > dayNumber(maxDate)) return null
    const date = localDay(ordinal)
    if (!date || (checkPredicate && this.#isDisabled(date))) return null
    return date
  }

  isSelectable(date: Date): boolean {
    if (!isValidDate(date)) return false
    return this.#selectable(dayNumber(date)) !== null
  }

  canSelectToday(): boolean {
    this.#syncTimeZone()
    const today = this.#readNow()
    if (!this.isSelectable(today)) return false
    const ordinal = dayNumber(today)

    if (this.mode === 'multiple') {
      const selected = this.#value as readonly Date[]
      return selected.some(date => dayNumber(date) === ordinal)
        || this.#options.maxSelections === null
        || selected.length < this.#options.maxSelections
    }
    if (this.mode === 'range') {
      const range = this.#value as CalendarRange
      return !range.start || !!range.end || this.#rangeAllowed(dayNumber(range.start), ordinal)
    }
    return true
  }

  #rangeAllowed(start: number, end: number, checkPredicate = true): boolean {
    const first = Math.min(start, end)
    const last = Math.max(start, end)
    const length = last - first + 1
    if ((this.#options.rangeValidationBudget !== null && length > this.#options.rangeValidationBudget) || length < this.#options.minRangeDays
      || (this.#options.maxRangeDays !== null && length > this.#options.maxRangeDays)) return false
    if (!this.#selectable(first, checkPredicate) || !this.#selectable(last, checkPredicate)) return false
    // Endpoints already establish the inclusive bounds. Interior days still
    // need checking: timezone transitions can skip an entire local date, and
    // an opaque disabledDate predicate may exclude any day in the interval.
    // Without a predicate, avoid constructing and normalizing each selection.
    // The optional validation budget can bound this linear work independently of maxRangeDays.
    if (checkPredicate && this.#options.disabledDate) {
      // Predicates may be dynamic; never reuse their results across actions.
      for (let n = first + 1; n < last; n += 1) {
        const date = localDay(n)
        if (!date || this.#isDisabled(date)) return false
      }
      return true
    }
    // A long range preview is often extended a day at a time. Cache only
    // existence of civil days in one contiguous interval, not user predicates
    // or selection constraints. Recheck endpoints and the host zone every time.
    const state = length > 32 ? currentTimeZoneState() : undefined
    const zone = state?.key
    // In UTC all intermediate Gregorian dates exist once the endpoints do.
    if (state?.zone === 'UTC') return true
    const cached = zone && this.#validatedCivilRange?.zone === zone ? this.#validatedCivilRange : null
    for (let n = first + 1; n < last; n += 1) {
      if (cached && n >= cached.first && n <= cached.last) {
        n = cached.last
        continue
      }
      const { year, month, day } = civilDayParts(n)
      if (!civilDayExists(year, month, day)) return false
    }
    if (zone) {
      const overlaps = cached && first <= cached.last + 1 && last >= cached.first - 1
      this.#validatedCivilRange = {
        zone,
        first: overlaps ? Math.min(first, cached.first) : first,
        last: overlaps ? Math.max(last, cached.last) : last,
      }
    }
    return true
  }

  #normalizeValue(value: CalendarSelectionValue, checkPredicate = true): CalendarSelectionValue {
    const ordinal = (date: Date): number => {
      if (!isValidDate(date)) throw new RangeError('Selection contains an invalid Date')
      return dayNumber(date)
    }
    const normalize = (day: number): Date => {
      const normalized = this.#selectable(day, checkPredicate)
      if (!normalized) throw new UnavailableSelectionError('Selection contains a disabled or out-of-bounds date')
      return normalized
    }
    if (this.mode === 'single') {
      if (value === null) return null
      if (!isValidDate(value)) throw new TypeError('Single selection requires Date or null')
      return normalize(ordinal(value))
    }
    if (this.mode === 'multiple') {
      if (!Array.isArray(value)) throw new TypeError('Multiple selection requires an array of dates')
      const sorted = new Map<number, Date>()
      // Read all civil days before a disabledDate callback can mutate the input.
      for (const day of Array.from(value as readonly Date[], ordinal)) {
        sorted.set(day, normalize(day))
      }
      if (this.#options.maxSelections !== null && sorted.size > this.#options.maxSelections) throw new UnavailableSelectionError('Too many selected dates')
      return [...sorted.entries()].sort((a, b) => a[0] - b[0]).map(([, date]) => date)
    }
    if (value === null || Array.isArray(value) || isValidDate(value) || typeof value !== 'object') {
      throw new TypeError('Range selection requires { start, end }')
    }
    const { start: rawStart, end: rawEnd } = value as CalendarRange
    if (rawStart === null) {
      if (rawEnd !== null) throw new RangeError('Range end requires a start')
      return { start: null, end: null }
    }
    const first = ordinal(rawStart)
    const last = rawEnd === null ? null : ordinal(rawEnd)
    const start = normalize(first)
    if (last === null) return { start, end: null }
    const end = normalize(last)
    if (!this.#rangeAllowed(first, last, checkPredicate)) throw new UnavailableSelectionError('Invalid date range')
    return first <= last ? { start, end } : { start: end, end: start }
  }

  #revalidateValue(checkPredicate = true): CalendarSelectionValue {
    try { return this.#normalizeValue(this.#value, checkPredicate) }
    catch (error) {
      if (!(error instanceof UnavailableSelectionError)) throw error
      return emptyValue(this.mode)
    }
  }

  setValue(value: CalendarSelectionValue): void {
    this.#assertMutationAllowed()
    this.#syncTimeZone()
    const next = this.#normalizeValue(value)
    if (matches(next, this.#value, this.mode)) return
    this.#commitValue(next, this.#firstValue(next))
    this.#emit({ type: 'state', reason: 'external' })
  }

  #commitValue(value: CalendarSelectionValue, viewDate: Date | null): void {
    const previousValue = this.#value
    const previousYear = this.#year
    const previousMonth = this.#month
    const previousHover = this.#hoverDay
    try {
      this.#value = value
      this.#hoverDay = null
      if (viewDate) this.#setMonth(viewDate.getFullYear(), viewDate.getMonth() + 1)
      // A selectable endpoint does not guarantee that every other cell in
      // its month can be read. Validate before announcing the new selection.
      this.getMonth()
    }
    catch (error) {
      this.#value = previousValue
      this.#year = previousYear
      this.#month = previousMonth
      this.#hoverDay = previousHover
      throw error
    }
  }

  update(
    options: CalendarSelectionOptions,
    state?: { readonly value: CalendarSelectionValue },
  ): void {
    this.#assertMutationAllowed()
    const mode = options.mode
    if (mode !== undefined && mode !== this.mode) throw new RangeError('Cannot change selection mode of an existing picker')
    const resolved = resolveOptions(options, this.#options)
    // Validate the selection AND the resulting visible month before announcing
    // the update. A disabledDate/now callback can throw while rendering even
    // when the picker has no current selection.
    const previousOptions = this.#options
    const previousTimeZone = this.#timeZone
    const previousValue = this.#value
    const previousYear = this.#year
    const previousMonth = this.#month
    const previousHover = this.#hoverDay
    try {
      this.#options = resolved
      this.#timeZone = currentTimeZoneState().key
      let next: CalendarSelectionValue
      if (state !== undefined) {
        next = this.#normalizeValue(state.value)
      }
      else next = this.#revalidateValue()
      this.#value = next
      this.#hoverDay = null
      if (state !== undefined) {
        const selected = this.#firstValue()
        if (selected) {
          this.#year = selected.getFullYear()
          this.#month = selected.getMonth() + 1
        }
      }
      this.#clampViewToBounds()
      this.#setMonth(this.#year, this.#month)
      this.getMonth()
    }
    catch (error) {
      this.#options = previousOptions
      this.#timeZone = previousTimeZone
      this.#value = previousValue
      this.#year = previousYear
      this.#month = previousMonth
      this.#hoverDay = previousHover
      throw error
    }
    this.#emit({ type: 'state', reason: 'options' })
  }

  #clampViewToBounds(): void {
    const current = this.#year * 12 + this.#month
    const min = this.#options.minDate
    const max = this.#options.maxDate
    if (min && current < min.getFullYear() * 12 + min.getMonth() + 1) {
      this.#year = min.getFullYear()
      this.#month = min.getMonth() + 1
    }
    else if (max && current > max.getFullYear() * 12 + max.getMonth() + 1) {
      this.#year = max.getFullYear()
      this.#month = max.getMonth() + 1
    }
  }

  #setMonth(year: number, month: number): boolean {
    if (!Number.isSafeInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return false
    const index = year * 12 + month
    if (this.#options.minDate && index < this.#options.minDate.getFullYear() * 12 + this.#options.minDate.getMonth() + 1) return false
    if (this.#options.maxDate && index > this.#options.maxDate.getFullYear() * 12 + this.#options.maxDate.getMonth() + 1) return false
    if (!localDay(civilDayNumber(year, month, 1)) && !localDay(civilDayNumber(year, month, daysInMonth(year, month)))) return false
    const changed = this.#year !== year || this.#month !== month
    this.#year = year
    this.#month = month
    return changed
  }

  setMonth(year: number, month: number): boolean {
    this.#assertMutationAllowed()
    const previousYear = this.#year
    const previousMonth = this.#month
    if (!this.#setMonth(year, month)) return false
    try {
      // Catch callback failures before exposing the new visible month.
      // Otherwise the model advances while the old DOM remains on screen.
      this.getMonth()
    }
    catch (error) {
      this.#year = previousYear
      this.#month = previousMonth
      throw error
    }
    this.#emit({ type: 'state', reason: 'navigate' })
    return true
  }
  navigate(delta: number): boolean {
    const { year, month } = shiftCalendarMonth(this.#year, this.#month, delta)
    return this.setMonth(year, month)
  }
  canNavigate(delta: number): boolean {
    const { year, month } = shiftCalendarMonth(this.#year, this.#month, delta)
    if (this.#options.minDate && year * 12 + month < this.#options.minDate.getFullYear() * 12 + this.#options.minDate.getMonth() + 1) return false
    if (this.#options.maxDate && year * 12 + month > this.#options.maxDate.getFullYear() * 12 + this.#options.maxDate.getMonth() + 1) return false
    return localDay(civilDayNumber(year, month, 1)) !== null
      || localDay(civilDayNumber(year, month, daysInMonth(year, month))) !== null
  }

  select(date: Date, reason: CalendarChangeReason = 'select'): boolean {
    this.#assertMutationAllowed()
    this.#syncTimeZone()
    if (!isValidDate(date)) return false
    const ordinal = dayNumber(date)
    const normalized = this.#selectable(ordinal)
    if (!normalized) return false
    let next: CalendarSelectionValue
    if (this.mode === 'single') {
      next = normalized
    }
    else if (this.mode === 'multiple') {
      const selected = new Map((this.#value as Date[]).map(item => [dayNumber(item), item] as const))
      if (selected.has(ordinal)) selected.delete(ordinal)
      else {
        if (this.#options.maxSelections !== null && selected.size >= this.#options.maxSelections) return false
        selected.set(ordinal, normalized)
      }
      next = [...selected.entries()].sort((a, b) => a[0] - b[0]).map(([, item]) => item)
    }
    else {
      const range = this.#value as CalendarRange
      if (!range.start || range.end) next = { start: normalized, end: null }
      else {
        const startOrdinal = dayNumber(range.start)
        if (!this.#rangeAllowed(startOrdinal, ordinal)) return false
        next = startOrdinal <= ordinal
          ? { start: range.start, end: normalized }
          : { start: normalized, end: range.start }
      }
    }
    if (matches(this.#value, next, this.mode)) return false
    this.#commitValue(next, normalized)
    this.#emit({ type: 'change', reason, value: cloneValue(next) })
    return true
  }

  selectToday(): boolean { return this.select(this.#readNow(), 'today') }

  clear(): boolean {
    this.#assertMutationAllowed()
    this.#syncTimeZone()
    const empty = emptyValue(this.mode)
    if (matches(this.#value, empty, this.mode)) return false
    this.#commitValue(empty, null)
    this.#emit({ type: 'change', reason: 'clear', value: cloneValue(empty) })
    return true
  }

  hover(date: Date | null): void {
    this.#assertMutationAllowed()
    this.#syncTimeZone()
    const range = this.mode === 'range' ? this.#value as CalendarRange : null
    const ordinal = range?.start && !range.end && date && isValidDate(date) ? dayNumber(date) : null
    const next = ordinal !== null && this.#rangeAllowed(dayNumber(range!.start!), ordinal) ? ordinal : null
    if (next === this.#hoverDay) return
    // Validate before notifying observers. The DOM widget stages its own
    // visible months and can clear a hidden preview without reading dates.
    if (this.#notifications.size > 0) this.getMonth()
    this.#hoverDay = next
    this.#emit({ type: 'state', reason: 'hover' })
  }

  /** Return an adjacent month snapshot without mutating the viewed month or selection. */
  getMonth(offset = 0): CalendarMonth {
    this.#syncTimeZone()
    if (!Number.isSafeInteger(offset)) throw new RangeError('Month offset must be a safe integer')
    const { year, month } = offset === 0
      ? { year: this.#year, month: this.#month }
      : shiftCalendarMonth(this.#year, this.#month, offset)
    const first = civilDayNumber(year, month, 1)
    const lead = (civilWeekday(first) - this.#options.weekStartsOn + 7) % 7
    const count = this.#options.fixedWeeks ? 42 : Math.ceil((lead + daysInMonth(year, month)) / 7) * 7
    const now = this.#readNow()
    const today = dayNumber(now)
    const selected = this.mode === 'single' && isValidDate(this.#value) ? dayNumber(this.#value) : null
    const multiple = this.mode === 'multiple' ? new Set((this.#value as Date[]).map(dayNumber)) : null
    const range = this.mode === 'range' ? this.#value as CalendarRange : null
    const start = range?.start ? dayNumber(range.start) : null
    const end = range?.end ? dayNumber(range.end) : null
    const previewEnd = start !== null && end === null ? this.#hoverDay : null
    const activeEnd = end ?? previewEnd
    const lo = start !== null && activeEnd !== null ? Math.min(start, activeEnd) : null
    const hi = start !== null && activeEnd !== null ? Math.max(start, activeEnd) : null
    // Derive the civil bounds once per snapshot, using the current local timezone.
    const { minDate, maxDate } = this.#options
    const minDay = minDate ? dayNumber(minDate) : -Infinity
    const maxDay = maxDate ? dayNumber(maxDate) : Infinity
    const days: CalendarDay[] = []
    for (let index = 0; index < count; index += 1) {
      const ordinal = first - lead + index
      const parts = civilDayParts(ordinal)
      const date = dayInterval(parts.year, parts.month, parts.day, false)?.[0] ?? null
      const disabled = !date || ordinal < minDay || ordinal > maxDay || this.#isDisabled(date)
      days.push({
        ...parts,
        date,
        outside: parts.year !== year || parts.month !== month,
        disabled,
        today: ordinal === today,
        selected: selected === ordinal || Boolean(multiple?.has(ordinal)) || ordinal === start || ordinal === end,
        rangeStart: ordinal === start,
        rangeEnd: ordinal === end,
        inRange: lo !== null && hi !== null && ordinal > lo && ordinal < hi,
        preview: previewEnd !== null && lo !== null && hi !== null && ordinal >= lo && ordinal <= hi,
      })
    }
    return { year, month, weekStartsOn: this.#options.weekStartsOn, days }
  }
}
