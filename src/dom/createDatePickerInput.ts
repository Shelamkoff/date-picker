import { nextGeneratedId, withGeneratedIdScope } from './generated-id.js'
import { shouldIgnoreKey } from './keyboard.js'
import { reconcilePickerSubmit, registerFormSubmitParticipant, type FormSubmitParticipant } from './form-submission.js'
import { listenShadowAncestorScroll, listenTreeEvent } from './tree-event.js'
import { UnavailableSelectionError, type CalendarSelectionValue } from '../core/calendar-selection.js'
import { isValidDate, normalizeBounds } from '../core/calendar.js'
import { DatePickerController } from '../core/controller.js'
import { dateTextPlaceholder, formatDateText, formatSelectionText, parseDateText, parseSelectionText, resolveDateFormat, resolveDateTextBounds, type DateFieldFormat } from '../core/dateText.js'
import { parsePeriodValue } from '../core/period.js'
import { normalizeTimeValue } from '../core/time.js'
import { CalendarDatePicker, captureCalendarWidgetOptions, type CalendarDatePickerOptions } from './CalendarDatePicker.js'
import { DatePicker, captureDateWidgetOptions, withWheelSelectionGuard, type DatePickerWidgetOptions } from './DatePicker.js'
import { createPeriodPicker, capturePeriodWidgetOptions, type PeriodPickerConfiguration } from './PeriodPicker.js'
import { resolvePopoverVerticalPlacement } from './PopoverPlacement.js'
import { TimePicker, captureTimeWidgetOptions, type TimePickerOptions } from './TimePicker.js'

type InputReason = 'input' | 'select' | 'clear' | 'today' | 'now' | 'reset'
type InputSettings<Value, Options> = {
  readonly label?: string
  readonly name?: string
  readonly form?: string
  readonly invalidMessage?: string
  readonly format?: DateFieldFormat
  readonly value?: Value
  readonly options?: Omit<Options, 'value' | 'onChange'>
  readonly onChange?: (value: Value, reason: InputReason) => void
}
export type WheelInputOptions = InputSettings<Date | null, DatePickerWidgetOptions> & { readonly view?: 'wheel' }
export type CalendarInputOptions = InputSettings<CalendarSelectionValue, CalendarDatePickerOptions> & { readonly view: 'calendar' }
export type TimeInputOptions = InputSettings<string | null, TimePickerOptions> & { readonly view: 'time' }
export type PeriodInputOptions = InputSettings<string | null, PeriodPickerConfiguration & { readonly inline?: boolean }> & { readonly view: 'period' }

export interface DatePickerInput<Value> {
  readonly element: HTMLElement
  readonly input: HTMLInputElement
  value: Value
  open(): void
  close(): void
  focus(): void
  /** Rebind native form listeners after moving the field into a different tree. */
  refreshFormOwner(): void
  /** Reconcile completed native resets before synchronously reading form data. */
  flushFormReset(): void
  destroy(): void
}

interface Widget<Value> {
  readonly element: HTMLElement
  readonly value: Value
  setValue(value: Value): void
  focus(): void
  destroy(): void
}

// Independently loaded package copies must allocate IDs in the same document namespace.
const PANEL_ID_KEY = Symbol.for('@shelamkoff/date-picker/input-panel-id')
function key(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (isValidDate(value)) return 'date:' + value.getTime()
  if (Array.isArray(value)) return 'multiple:' + value.map(key).join(',')
  if (typeof value === 'object' && 'start' in value && 'end' in value) return 'range:' + key(value.start) + '/' + key(value.end)
  return 'text:' + String(value)
}


function mountInput<Value>(host: HTMLElement, options: {
  label: string; placeholder: string; minWidth: number;
  name?: string | undefined; form?: string | undefined; invalidMessage?: string | undefined;
  disabled?: boolean | undefined; readOnly?: boolean | undefined; inline?: boolean | undefined;
  create: (host: HTMLElement, change: (value: Value, reason: InputReason) => void) => Widget<Value>;
  format: (value: Value) => string;
  parse: (text: string, previous: Value) => Value | undefined;
  closeAfter?: (value: Value, reason: InputReason) => boolean;
  onChange?: ((value: Value, reason: InputReason) => void) | undefined;
}): DatePickerInput<Value> {
  const document = host.ownerDocument
  const window = document.defaultView
  const events = new (window?.AbortController ?? AbortController)()
  const element = document.createElement('div')
  element.className = 'sdp-datepicker sdp-date-input'
  const label = document.createElement('label')
  label.className = 'sdp-date-input__label'
  const name = document.createElement('span')
  name.textContent = options.label
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'sdp-date-input__field'
  input.autocomplete = 'off'
  input.placeholder = options.placeholder
  if (options.name !== undefined) input.name = options.name
  if (options.form !== undefined) input.setAttribute('form', options.form)
  input.disabled = Boolean(options.disabled)
  input.readOnly = Boolean(options.readOnly)
  const popup = document.createElement('div')
  popup.className = 'sdp-date-input__panel'
  if (!options.inline) {
    popup.id = `sdp-date-input-panel-${nextGeneratedId(host, PANEL_ID_KEY, id => ({ ids: [`sdp-date-input-panel-${id}`] }))}`
    input.setAttribute('role', 'combobox')
    input.setAttribute('aria-haspopup', 'dialog')
    input.setAttribute('aria-expanded', 'false')
    input.setAttribute('aria-controls', popup.id)
    popup.setAttribute('role', 'dialog')
    popup.setAttribute('aria-label', options.label)
    if (typeof popup.showPopover === 'function') popup.setAttribute('popover', 'manual')
  }
  popup.hidden = !options.inline
  label.append(name, input)
  element.append(label, popup)

  let open = Boolean(options.inline)
  let popupLifetime = 0
  let opening = false
  let dirty = false
  let draftText = ''
  let invalidDraft = false
  let destroyed = false
  let committing = false
  let revision = 0
  let committedKey = ''
  const resetTasks = new Map<ReturnType<typeof setTimeout>, { event: Event; settle: () => void }>()
  let eventRoot: Node | undefined
  let releaseOutside: (() => void) | undefined
  let releaseValueWatch: (() => void) | undefined
  let retireWheelSelection: (() => void) | undefined
  let positionObserver: ResizeObserver | undefined
  let positionFrame: number | undefined
  // The host and the editable draft own independent messages. Native
  // validation exposes only one custom error, so keep the application's
  // message first until the application explicitly clears it.
  const nativeSetCustomValidity = input.setCustomValidity
  let applicationError = ''
  let draftError = ''
  let validityReleased = false
  function applyValidity(): void {
    nativeSetCustomValidity.call(input, applicationError || draftError)
  }
  function setCustomValidity(this: HTMLInputElement, message: string): void {
    if (validityReleased || this !== input || arguments.length === 0) {
      Reflect.apply(nativeSetCustomValidity, this, arguments)
      return
    }
    // Match native DOMString conversion, including an explicit undefined
    // and a throwing Symbol, without evaluating an accessor twice.
    const converted = `${message}`
    // Host coercion can retire the binding before conversion returns. The
    // outstanding native call still owns its already converted message,
    // but no longer owns the picker's draft state.
    if (validityReleased) {
      nativeSetCustomValidity.call(input, converted)
      return
    }
    applicationError = converted
    applyValidity()
  }
  Object.defineProperty(input, 'setCustomValidity', {
    configurable: true, writable: true, value: setCustomValidity,
  })
  function setDraftError(message: string): void {
    draftError = message
    applyValidity()
  }
  function releaseValidity(): void {
    validityReleased = true
    if (Object.getOwnPropertyDescriptor(input, 'setCustomValidity')?.value === setCustomValidity) {
      Reflect.deleteProperty(input, 'setCustomValidity')
      nativeSetCustomValidity.call(input, applicationError)
    }
  }
  function watchInvalidValue() {
    // Native validation runs before submit. A script correcting .value
    // without an input event must be able to clear our stale custom error.
    // Only shadow the native setter while our own error is present.
    if (releaseValueWatch || !Object.isExtensible(input) || Object.prototype.hasOwnProperty.call(input, 'value')) return
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')
    if (!descriptor?.get || !descriptor.set) return
    const write = descriptor.set
    function set(this: HTMLInputElement, text: string) {
      write.call(this, text)
      // Native string coercion can destroy the binding. The retained input
      // has completed its native write and no longer owns picker validity.
      if (!destroyed && this === input && input.value !== draftText) readDraft()
    }
    Object.defineProperty(input, 'value', { configurable: true, get: descriptor.get, set })
    releaseValueWatch = () => {
      if (Object.getOwnPropertyDescriptor(input, 'value')?.set === set) Reflect.deleteProperty(input, 'value')
      releaseValueWatch = undefined
    }
  }
  function invalid(value: boolean) {
    invalidDraft = value
    if (value) watchInvalidValue()
    else releaseValueWatch?.()
    setDraftError(value ? options.invalidMessage ?? 'Enter an available value.' : '')
    if (value) input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
  }
  function sync(value: Value) {
    draftText = options.format(value)
    input.value = draftText
    committedKey = key(value)
    invalid(false)
    dirty = false
  }
  const createWidget = () => options.create(popup, (value, reason) => {
    if (destroyed) return
    const before = committedKey
    sync(value)
    const token = ++revision
    const lifetime = popupLifetime
    if (before !== committedKey) options.onChange?.(value, reason)
    // A selection callback may advance the form or reopen the panel. Only
    // finish the original selection, and never take focus from its new owner.
    if (!destroyed && revision === token && popupLifetime === lifetime && options.closeAfter?.(value, reason)) {
      close()
      const active = document.activeElement
      const localFocus = (element.getRootNode() as Document | ShadowRoot).activeElement
      const unclaimed = !active || active === document.body || active === document.documentElement
      if (document.hasFocus() && (unclaimed || element.contains(localFocus))) {
        input.focus({ preventScroll: true })
      }
    }
  })
  const widget = withGeneratedIdScope(popup, host, () =>
    withWheelSelectionGuard(popup, {
      allowed: () => !input.matches(':disabled') && !input.readOnly,
      registerRetirement: retire => { retireWheelSelection = retire },
    }, createWidget))
  const baseline = widget.value
  try {
    sync(baseline)
    input.defaultValue = input.value
    host.append(element)
  } catch (error) {
    events.abort()
    widget.destroy()
    element.remove()
    throw error
  }

  function position() {
    if (destroyed || !open || options.inline || !window) return
    const anchor = input.getBoundingClientRect()
    const width = Math.min(window.innerWidth - 16, Math.max(anchor.width, options.minWidth))
    popup.style.width = `${Math.max(1, width)}px`
    popup.style.maxHeight = ''
    const placement = resolvePopoverVerticalPlacement({ anchorTop: anchor.top, anchorBottom: anchor.bottom, popoverHeight: popup.offsetHeight, viewportHeight: window.innerHeight })
    popup.style.maxHeight = `${placement.maxHeight}px`
    popup.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`
    popup.style.top = `${placement.openAbove ? anchor.top - popup.offsetHeight - 7 : anchor.bottom + 7}px`
  }
  function show() {
    bindEventRoot()
    if (destroyed || options.disabled || input.matches(':disabled') || options.inline || !element.isConnected) return
    if (open) {
      // A host may have completed hidePopover() before the queued toggle.
      // Reconcile that closed native panel, but not a show still in its
      // beforetoggle dispatch, or an already open/fallback panel.
      if (opening || typeof popup.showPopover !== 'function' || popup.matches(':popover-open')) return
      close()
    }
    open = true
    popupLifetime++
    popup.hidden = false
    const wasOpening = opening
    opening = true
    try {
      popup.showPopover?.()
      // beforetoggle can call close() before the browser actually opens the panel.
      if (!open) { hideNativePopover(); return }
      // A host can cancel beforetoggle without showPopover throwing.
      if (typeof popup.showPopover === 'function' && !popup.matches(':popover-open')) {
        close()
        return
      }
      input.setAttribute('aria-expanded', 'true')
      position()
      // Container layout can resize the input, while calendar navigation
      // can change the panel's natural content height without a viewport
      // event. Observe the widget's root (not the capped scroll viewport)
      // and the anchor only for this open lifetime.
      if (!positionObserver && window?.ResizeObserver) {
        const observer = new window.ResizeObserver(() => {
          if (positionObserver !== observer || positionFrame !== undefined) return
          // Positioning can itself change the observed widget's width. Do
          // not write that layout during ResizeObserver delivery.
          const frame = window.requestAnimationFrame(() => {
            if (positionObserver !== observer || positionFrame !== frame) return
            positionFrame = undefined
            position()
          })
          positionFrame = frame
        })
        positionObserver = observer
        observer.observe(input, { box: 'border-box' })
        observer.observe(widget.element, { box: 'border-box' })
      }
    } catch (error) { close(); throw error }
    finally { opening = wasOpening }
  }
  function hideNativePopover() {
    if (typeof popup.hidePopover === 'function' && popup.matches(':popover-open')) popup.hidePopover()
  }
  function retireDisabledSelection() {
    if (input.matches(':disabled') || input.readOnly) retireWheelSelection?.()
  }
  function close() {
    if (!open || options.inline) return
    open = false
    popupLifetime++
    // A close can hide the wheel before its native blur or settle task.
    // Once disabled/readonly, its old preview must not survive reopening.
    retireDisabledSelection()
    if (positionFrame !== undefined) window?.cancelAnimationFrame(positionFrame)
    positionFrame = undefined
    positionObserver?.disconnect()
    positionObserver = undefined
    hideNativePopover()
    popup.hidden = true
    input.setAttribute('aria-expanded', 'false')
  }
  function readDraft() {
    draftText = input.value
    dirty = true
    revision++
    invalid(false)
  }
  function isDraftClean() { return !dirty && input.value === draftText }
  function commit() {
    flushResets()
    // Disabled controls (including descendants of a disabled fieldset, except
    // its first legend) are omitted by the native form. Read-only controls
    // are also barred from native validation. Their custom errors must not
    // block submission, nor should their drafts be committed.
    if (input.matches(':disabled') || input.readOnly) return true
    if (destroyed || committing) return input.validity.valid
    // A host or the browser may update the text without firing an input event.
    if (input.value !== draftText) readDraft()
    // This result describes the draft, not native constraints. The submit
    // handler separately respects noValidate / formNoValidate.
    if (!dirty) return true
    committing = true
    try {
      const value = options.parse(draftText.trim(), widget.value)
      if (value === undefined) { invalid(true); return false }
      const before = committedKey
      try { widget.setValue(value) }
      catch (error) { if (!(error instanceof RangeError)) throw error; invalid(true); return false }
      sync(widget.value)
      revision++
      if (before !== committedKey) options.onChange?.(widget.value, input.value ? 'input' : 'clear')
      return true
    } finally { committing = false }
  }
  const listen = { signal: events.signal }
  // Native fieldsets disable the text control, not the div-based wheel.
  // Stop a new selection at the panel boundary even if it was already open.
  const guardDisabledSelection = (event: Event): void => {
    if (!input.matches(':disabled')) return
    const key = event.type === 'keydown' ? (event as KeyboardEvent).key : null
    if (key === 'Escape') return
    if (key !== 'Tab' && event.cancelable) event.preventDefault()
    event.stopPropagation()
  }
  for (const type of ['keydown', 'click', 'pointerdown', 'touchstart', 'wheel', 'scroll']) {
    popup.addEventListener(type, guardDisabledSelection, { ...listen, capture: true, passive: false })
  }
  if (!options.inline && typeof popup.showPopover === 'function') {
    // Observe the actual native close while the input is still disabled,
    // before the host can enable it and reopen ahead of the queued toggle.
    popup.addEventListener('beforetoggle', event => {
      if (open && (event as Event & { newState?: string }).newState === 'closed') retireDisabledSelection()
    }, listen)
    // A native close can also originate outside the binding. Check current
    // state, since the browser can coalesce several toggles into one event.
    popup.addEventListener('toggle', () => {
      if (open && !popup.matches(':popover-open')) close()
    }, listen)
  }
  input.addEventListener('click', show, listen)
  input.addEventListener('input', () => { bindEventRoot(); readDraft() }, listen)
  element.addEventListener('focusin', bindEventRoot, listen)
  element.addEventListener('pointerdown', bindEventRoot, listen)
  input.addEventListener('blur', event => { if (!open && !element.contains(event.relatedTarget as Node | null)) commit() }, listen)
  input.addEventListener('keydown', event => {
    if (shouldIgnoreKey(event)) return
    if (event.key === 'ArrowDown' || (event.key === 'Enter' && isDraftClean())) {
      event.preventDefault(); show(); widget.focus()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const lifetime = popupLifetime
      if (commit() && !destroyed && popupLifetime === lifetime) close()
    }
  }, listen)
  element.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || shouldIgnoreKey(event)) return
    // Native reset can replace the text before its queued model update.
    flushResets()
    if (destroyed || (!open && isDraftClean())) return
    event.preventDefault(); event.stopPropagation(); revision++; sync(widget.value); close(); input.focus({ preventScroll: true })
  }, listen)
  const outside = (_event: Event, inside: boolean) => {
    if (destroyed || inside) return
    const lifetime = popupLifetime
    commit()
    // A draft's change callback may close and reopen the field. This
    // interaction only owns the original popup, not the new lifetime.
    if (!destroyed && popupLifetime === lifetime) close()
  }
  const submitParticipant: FormSubmitParticipant = {
    input,
    belongsTo: form => !destroyed && input.form === form,
    commit: () => {
      // A submit triggered inside a non-submit change callback cannot settle
      // its still-running draft. Never attempt to recurse into that callback.
      if (committing && !input.matches(':disabled') && !input.readOnly && !isDraftClean()) return false
      return commit()
    },
    needsCommit: () => [...resetTasks.values()].some(task => task.event.eventPhase === 0)
      || (!input.matches(':disabled') && !input.readOnly && !isDraftClean()),
  }
  const submit = (event: Event) => {
    const form = input.form
    if (!form || event.defaultPrevented || event.target !== form || destroyed) return
    reconcilePickerSubmit(document, event, form, submitParticipant)
  }
  const reset = (event: Event) => {
    const form = input.form
    if (!form || event.target !== form || destroyed) return
    // Reconcile completed resets before the next native default action can
    // replace their text. Otherwise a canceled reset can mistake a later
    // reset's default value for a newer silent input edit.
    flushResets()
    if (destroyed || input.form !== form) return
    const token = revision
    const previousText = input.value
    const tree = element.getRootNode()
    // Native reset does not clear custom validity. Temporarily release our
    // validation error so a subsequent requestSubmit can reach its submit
    // handler. A canceled reset restores the error before accepting a submit.
    if (invalidDraft) setDraftError('')
    const settle = () => {
      if (destroyed) return
      // DOM clears event.target after dispatch for events inside shadow trees.
      // A silent edit after the native reset is newer than this queued task.
      const expected = event.defaultPrevented ? previousText : input.defaultValue
      if (revision === token && form === input.form && tree === element.getRootNode() && input.value !== expected) {
        readDraft()
        return
      }
      if (event.defaultPrevented || form !== input.form || tree !== element.getRootNode() || revision !== token) {
        input.value = draftText
        invalid(invalidDraft)
        return
      }
      const before = committedKey
      try { widget.setValue(baseline) }
      catch (error) {
        // A dynamic calendar constraint can reject the initial selection.
        // Keep the committed model and discard the native default text, but
        // do not hide unrelated errors thrown by host callbacks.
        if (!(error instanceof UnavailableSelectionError)) throw error
      }
      // Validation can invoke host callbacks which supersede this reset.
      if (destroyed || revision !== token) return
      sync(widget.value)
      revision++
      close()
      if (before !== committedKey) options.onChange?.(widget.value, 'reset')
    }
    const task = setTimeout(() => {
      resetTasks.delete(task)
      settle()
    }, 0)
    resetTasks.set(task, { event, settle })
  }

  function flushResets(): void {
    // At a later synchronous operation (e.g. form.reset(); requestSubmit())
    // the native reset has finished dispatching. Do not settle a reset still
    // on the stack, whose cancellation/default action is not yet known.
    for (const [task, pending] of [...resetTasks]) {
      if (pending.event.eventPhase !== 0 || !resetTasks.delete(task)) continue
      clearTimeout(task)
      pending.settle()
    }
  }
  // The outside listeners survive close/reopen and new draft edits. Only a
  // deferred ambiguous host hit must still own the original field state.
  function captureOutsideOwner(): () => boolean {
    const token = revision
    const lifetime = popupLifetime
    return () => !destroyed && revision === token && popupLifetime === lifetime
  }
  // The form may live in the document or in the input's shadow tree.
  function bindEventRoot() {
    if (destroyed) return
    const next = element.getRootNode()
    if (next === eventRoot && releaseOutside) return
    releaseOutside?.()
    const releasePointer = listenTreeEvent(element, 'pointerdown', outside, captureOutsideOwner)
    const releaseFocus = listenTreeEvent(element, 'focusin', outside, captureOutsideOwner)
    const releaseScroll = options.inline ? undefined : listenShadowAncestorScroll(element, position)
    releaseOutside = () => { releasePointer(); releaseFocus(); releaseScroll?.() }
    if (next === eventRoot) return
    if (eventRoot && eventRoot !== document) {
      eventRoot.removeEventListener('submit', submit, true)
      eventRoot.removeEventListener('reset', reset, true)
    }
    eventRoot = next
    if (next !== document) {
      next.addEventListener('submit', submit, { ...listen, capture: true })
      next.addEventListener('reset', reset, { ...listen, capture: true })
    }
  }
  document.addEventListener('submit', submit, { ...listen, capture: true })
  document.addEventListener('reset', reset, { ...listen, capture: true })
  bindEventRoot()
  window?.addEventListener('resize', position, listen)
  window?.addEventListener('scroll', position, { ...listen, capture: true })
  const releaseSubmitParticipant = registerFormSubmitParticipant(document, submitParticipant)

  return {
    element, input,
    get value() { return widget.value },
    set value(value) {
      if (destroyed) throw new Error('DatePickerInput has been destroyed')
      bindEventRoot()
      widget.setValue(value); sync(widget.value); revision++
    },
    open: show, close,
    focus: () => { if (!destroyed) { bindEventRoot(); input.focus({ preventScroll: true }) } },
    refreshFormOwner: () => { releaseOutside?.(); releaseOutside = undefined; bindEventRoot() },
    flushFormReset: flushResets,
    destroy() {
      if (destroyed) return
      destroyed = true; revision++
      releaseSubmitParticipant()
      for (const task of resetTasks.keys()) clearTimeout(task)
      resetTasks.clear()
      releaseValueWatch?.()
      if (invalidDraft) input.removeAttribute('aria-invalid')
      releaseValidity()
      events.abort()
      releaseOutside?.()
      releaseOutside = undefined
      eventRoot = undefined
      try { close() } finally {
        retireWheelSelection = undefined
        try { widget.destroy() } finally { element.remove() }
      }
    },
  }
}

function captureInputChange<Value>(callback: ((value: Value, reason: InputReason) => void) | undefined): typeof callback {
  if (callback != null && typeof callback !== 'function') throw new TypeError('onChange must be a function')
  return callback
}

export function createDatePickerInput(host: HTMLElement, config: CalendarInputOptions): DatePickerInput<CalendarSelectionValue>
export function createDatePickerInput(host: HTMLElement, config: TimeInputOptions | PeriodInputOptions): DatePickerInput<string | null>
export function createDatePickerInput(host: HTMLElement, config?: WheelInputOptions): DatePickerInput<Date | null>
export function createDatePickerInput(host: HTMLElement, config: WheelInputOptions | CalendarInputOptions | TimeInputOptions | PeriodInputOptions = {}): DatePickerInput<Date | null> | DatePickerInput<CalendarSelectionValue> | DatePickerInput<string | null> {
  const view = config.view
  if (view !== undefined && view !== 'wheel' && view !== 'calendar' && view !== 'time' && view !== 'period') throw new RangeError('Unknown editable picker view')
  // The editable text parser and its child widget must agree on structural settings.
  if (view === 'calendar') {
    const onChange = captureInputChange(config.onChange)
    const options = resolveDateTextBounds(captureCalendarWidgetOptions(config.options ?? {}))
    const format = resolveDateFormat(config.format ?? 'locale', options.locale)
    const mode = options.mode ?? 'single'
    const initial = config.value ?? (mode === 'range' ? { start: null, end: null } : mode === 'multiple' ? [] : null)
    return mountInput<CalendarSelectionValue>(host, {
      label: config.label ?? options.pickerLabel ?? 'Choose date', placeholder: options.placeholder ?? dateTextPlaceholder(format, false),
      minWidth: 256, name: config.name, form: config.form, invalidMessage: config.invalidMessage, disabled: options.disabled, inline: options.inline, readOnly: options.readOnly,
      create: (host, onChange) => new CalendarDatePicker(host, { ...options, inline: true, value: initial, onChange }),
      format: value => formatSelectionText(value, format), parse: text => parseSelectionText(text, format, mode),
      closeAfter: (value, reason) => reason === 'clear' || ((options.closeOnSelect ?? mode !== 'multiple') && (mode !== 'range' || Boolean(value && 'end' in value && value.end))),
      onChange,
    })
  }
  if (view === 'time') {
    const onChange = captureInputChange(config.onChange)
    const options = captureTimeWidgetOptions(config.options ?? {})
    resolveDateFormat(config.format ?? 'locale', options.locale)
    return mountInput<string | null>(host, {
      label: config.label ?? options.pickerLabel ?? 'Choose time', placeholder: options.placeholder ?? 'HH:mm',
      minWidth: 160, name: config.name, form: config.form, invalidMessage: config.invalidMessage, disabled: options.disabled, inline: options.inline,
      create: (host, onChange) => new TimePicker(host, { ...options, inline: true, value: config.value ?? null, onChange }),
      format: value => value ?? '', parse: text => {
        if (!text) return null
        try { return normalizeTimeValue(text, options) === text ? text : undefined } catch (error) { if (error instanceof RangeError) return undefined; throw error }
      }, onChange,
    })
  }
  if (view === 'period') {
    const onChange = captureInputChange(config.onChange)
    const settings = config.options ?? {}
    const period = capturePeriodWidgetOptions(settings)
    const { view: periodView, inline } = settings
    const options = { ...period, ...(periodView === undefined ? {} : { view: periodView }), inline }
    resolveDateFormat(config.format ?? 'locale', options.locale)
    const precision = options.precision ?? 'month'
    return mountInput<string | null>(host, {
      label: config.label ?? options.pickerLabel ?? (precision === 'month' ? 'Choose month' : 'Choose year'),
      placeholder: precision === 'month' ? 'YYYY-MM' : 'YYYY',
      minWidth: 256, name: config.name, form: config.form, invalidMessage: config.invalidMessage, disabled: options.disabled, readOnly: options.readOnly, inline: options.inline,
      create: (host, onChange) => createPeriodPicker(host, { ...options, value: config.value ?? null, onChange }),
      format: value => value ?? '', parse: text => text ? parsePeriodValue(text, precision) ?? undefined : null,
      closeAfter: () => options.view !== 'wheel', onChange,
    })
  }
  const onChange = captureInputChange(config.onChange)
  const settings = captureDateWidgetOptions(config.options ?? {})
  const options = resolveDateTextBounds(settings, settings.enableTime)
  const format = resolveDateFormat(config.format ?? 'locale', options.locale)
  return mountInput<Date | null>(host, {
    label: config.label ?? options.pickerLabel ?? 'Choose date', placeholder: options.placeholder ?? dateTextPlaceholder(format, options.enableTime ?? false),
    minWidth: options.enableTime ? 368 : 256, name: config.name, form: config.form, invalidMessage: config.invalidMessage, disabled: options.disabled, inline: options.inline,
    create: (host, onChange) => new DatePicker(host, { ...options, inline: true, value: config.value ?? null, onChange }),
    format: value => value ? formatDateText(value, format, options.enableTime) : '',
    parse: (text, previous) => {
      if (!text) return null
      const parsed = parseDateText(text, format, options.enableTime, previous,
        options.enableTime ? normalizeBounds(options.minDate, options.maxDate, true) : undefined)
      if (!parsed) return undefined
      const normalized = new DatePickerController(options, parsed).value
      return normalized && formatDateText(normalized, format, options.enableTime) === formatDateText(parsed, format, options.enableTime) ? normalized : undefined
    },
    onChange,
  })
}
