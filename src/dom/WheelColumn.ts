import { shouldIgnoreKey } from './keyboard.js'
import { nextGeneratedId } from './generated-id.js'
import { WheelMotion } from './WheelMotion.js'

export interface WheelItem {
  readonly value: number
  readonly label: string
  readonly numericLabel?: string
  readonly disabled?: boolean
}

export interface WheelColumnOptions {
  readonly document?: Document
  readonly idHost?: HTMLElement
  readonly ariaLabel: string
  readonly columnWidth?: string
  readonly itemHeight?: number
  readonly visibleItems?: number
  readonly loop?: boolean
  readonly signedInput?: boolean
  readonly selectionAllowed?: (() => boolean) | undefined
  readonly onChange: (value: number) => void
  readonly onConfirm?: (value: number) => void
}

interface NativePreviewGesture {
  generation: number
  readonly pointer: boolean
  ended: boolean
  readonly release: () => void
  timer: ReturnType<typeof setTimeout> | undefined
}

const WHEEL_ID_KEY = Symbol.for('@shelamkoff/date-picker/wheel-id')
const SCROLL_SETTLE_DELAY = 90
const INPUT_COMMIT_DELAY = 700
const COMPATIBILITY_CLICK_DELAY = 700
const POSITION_EPSILON = 0.5
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock'])

export class WheelColumn {
  readonly element: HTMLDivElement

  #items: readonly WheelItem[] = []
  #locale = 'en-US'
  #document: Document
  #value = 0
  #loop: boolean
  #itemHeight: number
  #visibleItems: number
  readonly #signedInput: boolean
  readonly #selectionAllowed: (() => boolean) | undefined
  #onChange: (value: number) => void
  #onConfirm: ((value: number) => void) | undefined
  #baseId: string
  #motion: WheelMotion
  #settleTimer: ReturnType<typeof setTimeout> | undefined
  #inputTimer: ReturnType<typeof setTimeout> | undefined
  #inputBuffer = ''
  #inputPreviewIndex = -1
  #inputPreviewValid = false
  #nativePreview: NativePreviewGesture | undefined
  #writeGeneration = 0
  #writing = false
  #cancelWriteFrame: (() => void) | undefined
  #interactive = false
  #destroyed = false
  #motionPreference: MediaQueryList | null = null
  #resizeObserver?: ResizeObserver
  #layoutHeight = 0

  constructor(options: WheelColumnOptions) {
    const ownerDocument = options.document ?? globalThis.document
    if (!ownerDocument) throw new TypeError('WheelColumn requires a DOM Document')
    if (typeof options.onChange !== 'function') throw new TypeError('WheelColumn onChange must be a function')

    this.#document = ownerDocument
    this.#loop = options.loop ?? false
    this.#itemHeight = normalizeItemHeight(options.itemHeight)
    this.#visibleItems = normalizeVisibleItems(options.visibleItems)
    this.#signedInput = options.signedInput ?? false
    this.#selectionAllowed = options.selectionAllowed
    this.#onChange = options.onChange
    this.#onConfirm = options.onConfirm
    const id = nextGeneratedId(options.idHost ?? ownerDocument, WHEEL_ID_KEY, id => ({ prefixes: [`sdp-wheel-${id}-option-`] }))
    this.#baseId = `sdp-wheel-${id}`

    const element = this.#document.createElement('div')
    element.className = 'sdp-wheel'
    element.setAttribute('role', 'listbox')
    element.setAttribute('aria-orientation', 'vertical')
    element.setAttribute('aria-label', options.ariaLabel)
    element.tabIndex = -1
    element.setAttribute('aria-disabled', 'true')
    element.style.width = options.columnWidth ?? '4rem'
    element.style.setProperty('--sdp-item-height', `${this.#itemHeight}px`)
    this.element = element
    this.#syncRowGeometry()

    const window = ownerDocument.defaultView
    this.#motionPreference = window?.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
    this.#motionPreference?.addEventListener?.('change', this.#handleMotionPreferenceChange)

    this.#motion = new WheelMotion({
      write: position => this.#writeVirtualPosition(position),
      requestFrame: callback => this.#requestFrame(callback),
      responseTime: 44,
      epsilon: 0.5,
      reducedMotion: this.#motionPreference?.matches ?? false,
    })

    if (window?.ResizeObserver) {
      this.#resizeObserver = new window.ResizeObserver(() => {
        const height = element.clientHeight
        if (height === this.#layoutHeight) return
        this.#layoutHeight = height
        // A resize notification can arrive after opening and after the
        // first wheel input. Never reset a pending selection or animation.
        if (height > 0 && !this.#motion.isMoving && this.#settleTimer === undefined && this.#inputTimer === undefined) this.recenter()
      })
      this.#resizeObserver.observe(element)
    }

    element.addEventListener('scroll', this.#handleScroll, { passive: true })
    element.addEventListener('wheel', this.#handleWheel, { passive: false })
    element.addEventListener('pointerdown', this.#beginNativeInteraction)
    element.addEventListener('touchstart', this.#beginNativeInteraction, { passive: true })
    element.addEventListener('keydown', this.#handleKeydown)
    element.addEventListener('click', this.#handleClick)
    element.addEventListener('blur', this.#handleBlur)
  }

  setAriaLabel(label: string): void {
    this.element.setAttribute('aria-label', label)
  }

  setLoop(loop: boolean): void {
    if (this.#loop === loop) return
    this.cancelPendingSelection()
    this.#loop = loop
    this.#syncLoopClass()
    this.#render()
    this.#queueRecenter()
  }

  setVisibleItems(value: number): void {
    const rows = normalizeVisibleItems(value)
    if (rows === this.#visibleItems) return
    this.#visibleItems = rows
    this.cancelPendingSelection()
    this.#syncRowGeometry()
    this.#render()
    this.#queueRecenter()
  }

  #syncRowGeometry(): void {
    this.element.style.setProperty('--sdp-visible-items', String(this.#visibleItems))
    this.element.style.setProperty('--sdp-spacer-height', `${this.#spacerHeight()}px`)
  }

  #spacerHeight(): number { return ((this.#visibleItems - 1) / 2) * this.#itemHeight }

  setItems(items: readonly WheelItem[], value: number, locale = this.#locale): void {
    this.#locale = locale
    const discardedPreview = this.#clearInput()
    const sameItems = wheelItemsEqual(this.#items, items)
    const valueChanged = this.#value !== value

    if (sameItems) {
      this.#value = value
      if (valueChanged) {
        this.cancelPendingSelection()
        this.#updateSelectionState()
      }
      // A discarded typing preview may have centered an uncommitted option
      // even when the committed value and options have not changed.
      if (valueChanged || discardedPreview) this.#queueRecenter()
      return
    }

    this.cancelPendingSelection()
    this.#items = items
    this.#value = value
    this.#syncLoopClass()
    this.#render()
    this.#queueRecenter()
  }

  setValue(value: number): void {
    if (this.#value === value) return
    this.cancelPendingSelection()
    this.#value = value
    this.#updateSelectionState()
    this.#queueRecenter()
  }

  setInteractive(interactive: boolean): void {
    if (this.#destroyed || this.#interactive === interactive) return
    this.#interactive = interactive
    this.element.tabIndex = interactive ? 0 : -1
    if (interactive) this.element.removeAttribute('aria-disabled')
    else {
      this.element.setAttribute('aria-disabled', 'true')
      this.cancelPendingSelection()
      this.#queueRecenter()
    }
  }

  cancelPendingSelection(): void {
    this.#releaseNativePreview()
    this.#clearInput()
    this.#clearSettleTimer()
    this.#motion.cancel()
    this.#writeGeneration += 1
    this.#cancelWriteFrame?.()
    this.#cancelWriteFrame = undefined
    this.#writing = false
  }

  recenter(): void {
    // Visible noninteractive wheels still present the committed value.
    // Recentring is a silent geometry operation, not a user selection.
    if (this.#destroyed || this.element.clientHeight === 0) return
    this.#releaseNativePreview()
    const sourceIndex = this.#activeSourceIndex()
    if (sourceIndex < 0) return
    this.#layoutHeight = this.element.clientHeight
    this.#clearSettleTimer()
    this.#motion.reset(this.#centralPositionForSource(sourceIndex))
  }

  focus(): void {
    if (!this.#destroyed) this.element.focus({ preventScroll: true })
  }

  destroy(): void {
    if (this.#destroyed) return
    this.#destroyed = true
    this.#interactive = false
    this.cancelPendingSelection()
    this.#resizeObserver?.disconnect()
    this.#motionPreference?.removeEventListener?.('change', this.#handleMotionPreferenceChange)
    this.element.removeEventListener('scroll', this.#handleScroll)
    this.element.removeEventListener('wheel', this.#handleWheel)
    this.element.removeEventListener('pointerdown', this.#beginNativeInteraction)
    this.element.removeEventListener('touchstart', this.#beginNativeInteraction)
    this.element.removeEventListener('keydown', this.#handleKeydown)
    this.element.removeEventListener('click', this.#handleClick)
    this.element.removeEventListener('blur', this.#handleBlur)
  }

  #render(): void {
    this.#clearInput()
    this.#clearSettleTimer()
    this.#motion.cancel()

    const fragment = this.#document.createDocumentFragment()
    const loop = this.#hasLoopingItems()
    const centerCycle = loop ? this.#centerCycle() : 0
    const appendSpacer = (): void => {
      const spacer = this.#document.createElement('div')
      spacer.className = 'sdp-wheel__spacer'
      spacer.setAttribute('aria-hidden', 'true')
      fragment.append(spacer)
    }
    if (!loop) appendSpacer()
    const cycles = 2 * centerCycle + 1
    for (let cycle = 0; cycle < cycles; cycle += 1) {
      this.#items.forEach((item, sourceIndex) => {
        const option = this.#document.createElement('div')
        option.id = `${this.#baseId}-option-${cycle}-${sourceIndex}`
        option.className = 'sdp-wheel__option'
        option.dataset.value = String(item.value)
        option.dataset.sourceIndex = String(sourceIndex)
        option.dataset.cycle = String(cycle)
        option.textContent = item.label

        const semantic = cycle === centerCycle
        if (semantic) {
          option.setAttribute('role', 'option')
          option.setAttribute('aria-selected', String(item.value === this.#value))
          if (item.disabled) option.setAttribute('aria-disabled', 'true')
        }
        else {
          option.setAttribute('aria-hidden', 'true')
        }

        if (item.value === this.#value) option.classList.add('is-selected')
        if (item.disabled) option.classList.add('is-disabled')
        fragment.append(option)
      })
    }

    if (!loop) appendSpacer()

    this.element.replaceChildren(fragment)
    this.#updateActiveDescendant()
  }

  #hasLoopingItems(): boolean {
    return this.#loop && this.#items.length > 0
  }

  #syncLoopClass(): void {
    this.element.classList.toggle('is-looping', this.#hasLoopingItems())
  }

  #centerCycle(): number { return Math.ceil(((this.#visibleItems + 1) / 2) / this.#items.length) }
  #loopOrigin(): number { return this.#centerCycle() * this.#cycleHeight() - this.#spacerHeight() }

  #activeSourceIndex(): number {
    return this.#items.findIndex(item => item.value === this.#value)
  }

  #centralPositionForSource(sourceIndex: number): number {
    return sourceIndex * this.#itemHeight
  }

  #cycleHeight(): number {
    return this.#items.length * this.#itemHeight
  }

  #normalizePhysicalPosition(position: number): number {
    if (!Number.isFinite(position)) return this.element.scrollTop
    if (!this.#hasLoopingItems()) return position
    const cycleHeight = this.#cycleHeight()
    return this.#loopOrigin() + positiveModulo(position, cycleHeight)
  }

  #physicalToVirtual(physical: number, reference: number): number {
    if (!this.#hasLoopingItems()) return physical
    const cycleHeight = this.#cycleHeight()
    const normalized = positiveModulo(physical - this.#loopOrigin(), cycleHeight)
    const cycle = Math.round((reference - normalized) / cycleHeight)
    return normalized + cycle * cycleHeight
  }

  #writeVirtualPosition(position: number): void {
    if (this.#destroyed) return
    const physical = this.#normalizePhysicalPosition(position)
    const generation = ++this.#writeGeneration
    this.#cancelWriteFrame?.()
    this.#writing = true
    this.element.scrollTop = physical
    this.#cancelWriteFrame = this.#requestFrame(() => {
      if (this.#writeGeneration === generation) {
        this.#writing = false
        this.#cancelWriteFrame = undefined
      }
    })
  }

  #maximumScrollTop(): number {
    return Math.max(0, this.element.scrollHeight - this.element.clientHeight)
  }

  #clampVirtualPosition(position: number): number {
    if (!Number.isFinite(position)) return this.#motion.target
    if (this.#hasLoopingItems()) return position
    return Math.min(this.#maximumScrollTop(), Math.max(0, position))
  }

  #normalizedWheelDelta(event: WheelEvent): number {
    const pixels = event.deltaMode === 1
      ? event.deltaY * this.#itemHeight
      : event.deltaMode === 2
        ? event.deltaY * Math.max(this.#itemHeight, this.element.clientHeight)
        : event.deltaY

    if (!Number.isFinite(pixels) || pixels === 0) return 0
    const magnitude = this.#itemHeight * Math.tanh(Math.abs(pixels) / this.#itemHeight)
    return Math.sign(pixels) * magnitude
  }

  #canConsumeDelta(delta: number): boolean {
    if (this.#hasLoopingItems()) return this.#items.length > 1 && this.#items.filter(item => !item.disabled).length > 1
    const target = this.#motion.target
    const next = this.#clampVirtualPosition(target + delta)
    return Math.abs(next - target) > POSITION_EPSILON
  }

  #sourceIndexForPosition(position: number): number {
    if (!this.#items.length) return -1
    const rawIndex = Math.round(position / this.#itemHeight)
    if (this.#hasLoopingItems()) {
      const sourceIndex = positiveModulo(rawIndex, this.#items.length)
      return nearestEnabledSourceIndex(this.#items, sourceIndex, true)
    }
    const sourceIndex = Math.min(this.#items.length - 1, Math.max(0, rawIndex))
    return nearestEnabledSourceIndex(this.#items, sourceIndex, false)
  }

  #alignedVirtualPosition(position: number, sourceIndex: number): number {
    const base = sourceIndex * this.#itemHeight
    if (!this.#hasLoopingItems()) return base
    const cycleHeight = this.#cycleHeight()
    const cycle = Math.round((position - base) / cycleHeight)
    return base + cycle * cycleHeight
  }

  #queueRecenter(): void {
    // A view change may queue a recenter just before a callback starts a
    // newer wheel or keyboard interaction. Never retire that newer work.
    const generation = this.#motion.generation
    queueMicrotask(() => {
      if (!this.#destroyed && generation === this.#motion.generation) this.recenter()
    })
  }

  #requestFrame(callback: FrameRequestCallback): () => void {
    const view = this.#document.defaultView
    if (view && typeof view.requestAnimationFrame === 'function') {
      const id = view.requestAnimationFrame(callback)
      return () => view.cancelAnimationFrame(id)
    }
    let active = true
    queueMicrotask(() => { if (active) callback(0) })
    return () => { active = false }
  }

  #clearSettleTimer(): void {
    if (this.#settleTimer !== undefined) clearTimeout(this.#settleTimer)
    this.#settleTimer = undefined
    this.element.classList.remove('is-settling')
  }

  #scheduleSettle(generation: number): void {
    this.#clearSettleTimer()
    this.element.classList.add('is-settling')
    this.#settleTimer = setTimeout(() => {
      this.#settleTimer = undefined
      this.element.classList.remove('is-settling')
      if (!this.#interactive || this.#destroyed || generation !== this.#motion.generation) return
      this.#settleSelection(generation)
    }, SCROLL_SETTLE_DELAY)
  }

  #beginNativeInteraction = (event: PointerEvent | TouchEvent): void => {
    if (!this.#interactive || this.#destroyed) return
    const previous = this.#nativePreview
    const inherited = previous?.generation === this.#motion.generation
    const discarded = this.#clearInput()
    this.#clearSettleTimer()
    const virtual = this.#physicalToVirtual(this.element.scrollTop, this.#motion.position)
    const generation = this.#motion.adopt(virtual)
    // Prefer the actual touch lifecycle when both events describe the same
    // gesture. Native panning can cancel PointerEvents before touchend.
    // If touchstart arrived first, do not replace its listener with a pointer.
    if (inherited && previous && !previous.pointer && !previous.ended && event.type === 'pointerdown'
      && (event as PointerEvent).pointerType === 'touch') {
      previous.generation = generation
      return
    }
    this.#releaseNativePreview()
    if (discarded || inherited) this.#watchNativePreview(event, generation)
  }

  #watchNativePreview(event: PointerEvent | TouchEvent, generation: number): void {
    const pointer = event.type === 'pointerdown'
    const pointerId = pointer ? (event as PointerEvent).pointerId : undefined
    const delayedClick = !pointer || (event as PointerEvent).pointerType !== 'mouse'
    const touchId = pointer ? undefined : (event as TouchEvent).changedTouches[0]?.identifier
    const endType = pointer ? 'pointerup' : 'touchend'
    const cancelType = pointer ? 'pointercancel' : 'touchcancel'
    const gesture: NativePreviewGesture = {
      generation, pointer, ended: false, timer: undefined,
      release: () => {
        this.#document.removeEventListener(endType, end, true)
        this.#document.removeEventListener(cancelType, end, true)
      },
    }
    const end = (candidate: Event): void => {
      if (this.#nativePreview !== gesture || gesture.ended) return
      if (pointer && (candidate as PointerEvent).pointerId !== pointerId) return
      if (!pointer && touchId !== undefined
        && !Array.from((candidate as TouchEvent).changedTouches).some(touch => touch.identifier === touchId)) return
      gesture.ended = true
      gesture.release()
      // A touch/pen compatibility click can arrive after pointerup. Let it
      // select its actual target, or let a native pan adopt scroll, before
      // restoring a preview abandoned without either action.
      const delay = candidate.type === cancelType ? SCROLL_SETTLE_DELAY : delayedClick ? COMPATIBILITY_CLICK_DELAY : 0
      gesture.timer = setTimeout(() => this.#restoreNativePreview(gesture), delay)
    }
    this.#nativePreview = gesture
    this.#document.addEventListener(endType, end, true)
    this.#document.addEventListener(cancelType, end, true)
  }

  #releaseNativePreview(): void {
    const gesture = this.#nativePreview
    if (!gesture) return
    this.#nativePreview = undefined
    gesture.release()
    if (gesture.timer !== undefined) clearTimeout(gesture.timer)
  }

  #restoreNativePreview(gesture = this.#nativePreview): void {
    if (!gesture || this.#nativePreview !== gesture) return
    const owned = gesture.generation === this.#motion.generation && this.#interactive && !this.#destroyed
    this.#releaseNativePreview()
    // WebKit can deliver the scroll event after the pointer has been
    // released. Preserve any movement already visible in scrollTop.
    if (owned && !this.#adoptScrollPosition()) this.recenter()
  }

  #handleWheel = (event: WheelEvent): void => {
    if (
      !this.#interactive
      || this.#destroyed
      || event.defaultPrevented
      || event.ctrlKey
    ) {
      return
    }

    const delta = this.#normalizedWheelDelta(event)
    if (delta === 0 || !this.#canConsumeDelta(delta)) return

    event.preventDefault()
    this.#releaseNativePreview()
    this.#clearInput()
    this.#clearSettleTimer()
    const generation = this.#motion.input(delta, position => this.#clampVirtualPosition(position))
    this.#scheduleSettle(generation)
  }

  #handleScroll = (): void => {
    if (!this.#interactive || this.#destroyed || this.#motion.isMoving || this.#writing) return
    this.#adoptScrollPosition()
  }

  #adoptScrollPosition(): boolean {
    const current = this.element.scrollTop
    const virtual = this.#physicalToVirtual(current, this.#motion.position)
    // A delayed notification of our own write must not schedule a commit
    // of a keyboard draft or replace the current gesture.
    if (Math.abs(virtual - this.#motion.position) <= POSITION_EPSILON) return false
    this.#releaseNativePreview()
    const generation = this.#motion.adopt(virtual)

    if (this.#hasLoopingItems()) {
      const normalized = this.#normalizePhysicalPosition(virtual)
      if (Math.abs(normalized - current) > POSITION_EPSILON) this.#writeVirtualPosition(virtual)
    }

    this.#scheduleSettle(generation)
    return true
  }

  #settleSelection(generation: number): void {
    if (generation !== this.#motion.generation || !this.#items.length || !this.#canCommitSelection()) return
    const position = this.#motion.target
    const sourceIndex = this.#sourceIndexForPosition(position)
    if (sourceIndex < 0) return

    const target = this.#clampVirtualPosition(this.#alignedVirtualPosition(position, sourceIndex))
    this.#motion.snap(target, generation, () => this.#commitSettledSelection(sourceIndex, generation))
  }

  #commitSettledSelection(sourceIndex: number, generation: number): void {
    if (
      generation !== this.#motion.generation
      || !this.#interactive
      || this.#destroyed
    ) {
      return
    }

    const item = this.#items[sourceIndex]
    if (!item || item.disabled || !this.#canCommitSelection()) return

    const changed = this.#value !== item.value
    this.#value = item.value
    this.#updateSelectionState()
    if (changed) this.#onChange(item.value)
  }

  #handleClick = (event: MouseEvent): void => {
    if (!this.#interactive || this.#destroyed) return
    if (event.defaultPrevented) {
      this.#restoreNativePreview()
      return
    }
    const discarded = this.#clearInput()
    const option = findOptionFromEvent(event, this.element)
    if (!option) {
      if (this.#nativePreview) this.#restoreNativePreview()
      else if (discarded) this.recenter()
      return
    }

    const sourceIndex = Number(option.dataset.sourceIndex)
    if (!Number.isInteger(sourceIndex)) {
      this.#restoreNativePreview()
      return
    }
    this.focus()
    const item = this.#items[sourceIndex]
    if (!item || item.disabled) {
      this.#restoreNativePreview()
      return
    }
    this.#chooseSourceIndex(sourceIndex, true)
  }

  #handleBlur = (): void => {
    if (this.#inputPreviewIndex >= 0) this.#commitInput()
  }

  #enabledSourceIndexes(): number[] {
    return this.#items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.disabled)
      .map(({ index }) => index)
  }

  #canCommitSelection(): boolean {
    if (this.#selectionAllowed?.() ?? true) return true
    // The enabled gesture may finish after a native field/fieldset becomes
    // disabled or readonly. Retire only the uncommitted visual draft.
    this.#clearInput()
    this.recenter()
    return false
  }

  #chooseSourceIndex(sourceIndex: number, explicit = false): void {
    const item = this.#items[sourceIndex]
    if (!item || item.disabled || !this.#canCommitSelection()) return

    this.#releaseNativePreview()
    this.#clearInput()
    this.#clearSettleTimer()
    const changed = this.#value !== item.value
    this.#value = item.value
    this.#updateSelectionState()
    this.#motion.reset(this.#centralPositionForSource(sourceIndex))
    if (changed) this.#onChange(item.value)
    else if (explicit) this.#onConfirm?.(item.value)
  }

  #move(step: number): void {
    this.#clearInput()
    const enabled = this.#enabledSourceIndexes()
    if (!enabled.length) return
    const currentPosition = enabled.indexOf(this.#activeSourceIndex())
    if (currentPosition < 0) {
      const fallback = step < 0 && this.#loop ? enabled[enabled.length - 1] : enabled[0]
      if (fallback !== undefined) this.#chooseSourceIndex(fallback)
      return
    }

    let nextPosition = currentPosition + step
    if (this.#loop) nextPosition = positiveModulo(nextPosition, enabled.length)
    else nextPosition = Math.min(enabled.length - 1, Math.max(0, nextPosition))

    const sourceIndex = enabled[nextPosition]
    if (sourceIndex !== undefined) this.#chooseSourceIndex(sourceIndex)
  }

  #handleKeydown = (event: KeyboardEvent): void => {
    if (!this.#interactive || this.#destroyed || shouldIgnoreKey(event)) return
    // A modifier may be part of the next character (e.g. mixed-case
    // month text or Shift+Tab), not the end of the pending input.
    if (MODIFIER_KEYS.has(event.key)) return

    if (event.key === 'Backspace' && this.#inputBuffer) {
      event.preventDefault()
      const characters = Array.from(this.#inputBuffer)
      characters.pop()
      const next = characters.join('')
      if (next) this.#setInput(next)
      else {
        this.#clearInput()
        this.recenter()
      }
      return
    }

    if (event.key === 'Delete' && this.#inputBuffer) {
      event.preventDefault()
      this.#clearInput()
      this.recenter()
      return
    }

    if (event.key === 'Enter' && this.#inputPreviewIndex >= 0) {
      event.preventDefault()
      this.#commitInput()
      return
    }

    if (event.key === 'Tab' && this.#inputPreviewIndex >= 0) {
      this.#commitInput()
      return
    }

    if (
      !event.ctrlKey
      && !event.metaKey
      && !event.altKey
      && (isWheelInputCharacter(event.key) || (this.#signedInput && isWheelMinusSign(event.key)))
    ) {
      if (this.#appendInput(event.key)) event.preventDefault()
      return
    }

    const discardedPreview = this.#clearInput()
    const pageStep = Math.max(1, this.#visibleItems - 1)
    switch (event.key) {
      case 'ArrowUp': event.preventDefault(); this.#move(-1); break
      case 'ArrowDown': event.preventDefault(); this.#move(1); break
      case 'PageUp': event.preventDefault(); this.#move(-pageStep); break
      case 'PageDown': event.preventDefault(); this.#move(pageStep); break
      case 'Home': {
        event.preventDefault()
        const index = this.#enabledSourceIndexes()[0]
        if (index !== undefined) this.#chooseSourceIndex(index)
        break
      }
      case 'End': {
        event.preventDefault()
        const enabled = this.#enabledSourceIndexes()
        const index = enabled[enabled.length - 1]
        if (index !== undefined) this.#chooseSourceIndex(index)
        break
      }
      case 'Enter':
      case ' ': {
        event.preventDefault()
        this.recenter()
        if (!discardedPreview && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
          const item = this.#items[this.#activeSourceIndex()]
          if (item && !item.disabled) this.#onConfirm?.(item.value)
        }
        break
      }
      default:
        if (discardedPreview) this.recenter()
    }
  }

  #appendInput(character: string): boolean {
    if (this.#signedInput && isWheelMinusSign(character)) return this.#previewUnmatchedSignedInput(character)
    const signed = this.#signedInput && hasWheelMinusPrefix(this.#inputBuffer)
    const attempts = this.#inputBuffer
      ? signed ? [`${this.#inputBuffer}${character}`] : [`${this.#inputBuffer}${character}`, character]
      : [character]

    for (const attempt of attempts) {
      const match = findWheelInputMatch(this.#items, attempt, this.#activeSourceIndex(), this.#locale)
      if (!match) continue
      this.#inputBuffer = attempt
      this.#showInputPreview(match.index)
      // Complete a signed entry only after the buffer is confirmed. A
      // unique negative prefix can still be followed by an invalid digit.
      if (match.unique && !hasWheelMinusPrefix(attempt)) this.#commitInput()
      else this.#scheduleInputCommit()
      return true
    }

    // A signed entry owns its whole numeric draft. Never reinterpret an
    // unavailable negative prefix as an unrelated positive digit.
    if (signed) return this.#previewUnmatchedSignedInput(attempts[0]!)
    // Reject invalid input without leaving a non-selected option centered.
    if (this.#clearInput()) this.recenter()
    return false
  }

  #setInput(input: string): void {
    const match = findWheelInputMatch(this.#items, input, this.#activeSourceIndex(), this.#locale)
    if (!match) {
      if (this.#signedInput && hasWheelMinusPrefix(input)) {
        this.#previewUnmatchedSignedInput(input)
        return
      }
      this.#clearInput()
      this.recenter()
      return
    }
    this.#inputBuffer = input
    this.#showInputPreview(match.index)
    if (match.unique && !hasWheelMinusPrefix(input)) this.#commitInput()
    else this.#scheduleInputCommit()
  }

  #previewUnmatchedSignedInput(input: string): boolean {
    const sourceIndex = this.#activeSourceIndex()
    if (sourceIndex < 0) return false
    // Keep an incomplete minus or unavailable signed value editable,
    // showing only the committed option as the noncommittable preview.
    this.#inputBuffer = input
    this.#showInputPreview(sourceIndex, false)
    this.#scheduleInputCommit()
    return true
  }

  #showInputPreview(sourceIndex: number, valid = true): void {
    this.#releaseNativePreview()
    this.#clearInputPreview()
    this.#inputPreviewIndex = sourceIndex
    this.#inputPreviewValid = valid
    this.element.classList.add('is-typing')
    this.element.dataset.input = this.#inputBuffer
    for (const option of this.element.querySelectorAll<HTMLElement>(`[data-source-index="${sourceIndex}"]`)) {
      option.classList.add('is-input-preview')
      option.dataset.input = this.#inputBuffer
    }
    this.#motion.reset(this.#centralPositionForSource(sourceIndex))
    this.#updateActiveDescendant()
  }

  #scheduleInputCommit(): void {
    if (this.#inputTimer !== undefined) clearTimeout(this.#inputTimer)
    this.#inputTimer = setTimeout(() => {
      this.#inputTimer = undefined
      this.#commitInput()
    }, INPUT_COMMIT_DELAY)
  }

  #commitInput(): void {
    const sourceIndex = this.#inputPreviewIndex
    if (sourceIndex < 0) return
    if (!this.#inputPreviewValid) {
      this.#clearInput()
      this.recenter()
      return
    }
    this.#chooseSourceIndex(sourceIndex, true)
  }

  #clearInputPreview(): void {
    for (const option of this.element.querySelectorAll<HTMLElement>('.sdp-wheel__option.is-input-preview')) {
      option.classList.remove('is-input-preview')
      option.removeAttribute('data-input')
    }
  }

  #clearInput(): boolean {
    if (this.#inputTimer !== undefined) clearTimeout(this.#inputTimer)
    this.#inputTimer = undefined
    const hadPreview = this.#inputPreviewIndex >= 0
    if (!this.#inputBuffer && !hadPreview) return false
    this.#inputBuffer = ''
    this.#inputPreviewIndex = -1
    this.#inputPreviewValid = false
    this.element.classList.remove('is-typing')
    this.element.removeAttribute('data-input')
    this.#clearInputPreview()
    this.#updateActiveDescendant()
    return hadPreview
  }

  #updateSelectionState(): void {
    for (const option of this.element.querySelectorAll<HTMLElement>('.sdp-wheel__option.is-selected')) {
      option.classList.remove('is-selected')
    }
    for (const option of this.element.querySelectorAll<HTMLElement>('[role="option"][aria-selected="true"]')) {
      option.setAttribute('aria-selected', 'false')
    }

    const sourceIndex = this.#activeSourceIndex()
    if (sourceIndex >= 0) {
      for (const option of this.element.querySelectorAll<HTMLElement>(`[data-source-index="${sourceIndex}"]`)) {
        option.classList.add('is-selected')
        if (option.getAttribute('role') === 'option') option.setAttribute('aria-selected', 'true')
      }
    }
    this.#updateActiveDescendant()
  }

  #updateActiveDescendant(): void {
    const sourceIndex = this.#inputPreviewIndex >= 0
      ? this.#inputPreviewIndex
      : this.#activeSourceIndex()
    if (sourceIndex < 0) {
      this.element.removeAttribute('aria-activedescendant')
      return
    }
    const cycle = this.#hasLoopingItems() ? this.#centerCycle() : 0
    this.element.setAttribute('aria-activedescendant', `${this.#baseId}-option-${cycle}-${sourceIndex}`)
  }

  #handleMotionPreferenceChange = (event: MediaQueryListEvent): void => {
    this.#motion.setReducedMotion(event.matches)
  }
}

interface WheelInputMatch {
  readonly index: number
  readonly unique: boolean
}

function findWheelInputMatch(
  items: readonly WheelItem[],
  input: string,
  currentIndex: number,
  locale: string,
): WheelInputMatch | null {
  const magnitude = normalizeWheelInput(input, locale)
  if (!magnitude) return null
  const query = hasWheelMinusPrefix(input) ? `-${magnitude}` : magnitude

  const matches: number[] = []
  const exact: number[] = []
  items.forEach((item, index) => {
    if (item.disabled) return
    const tokens = wheelInputTokens(item, locale)
    if (!tokens.some(token => token.startsWith(query))) return
    matches.push(index)
    if (tokens.includes(query)) exact.push(index)
  })
  if (!matches.length) return null

  const preferred = nearestIndex(exact.length ? exact : matches, currentIndex)
  return { index: preferred, unique: matches.length === 1 }
}

function wheelInputTokens(item: WheelItem, locale: string): readonly string[] {
  const numericSign = item.value < 0 ? '-' : ''
  const token = (label: string): string => {
    const normalized = normalizeWheelInput(label, locale)
    return normalized ? numericSign + normalized : ''
  }
  return [...new Set([
    token(String(item.value)),
    token(item.label),
    ...(item.numericLabel ? [token(item.numericLabel)] : []),
  ].filter(Boolean))]
}

function isWheelMinusSign(value: string): boolean {
  return value === '−' || value.normalize('NFKC') === '-'
}

function hasWheelMinusPrefix(value: string): boolean {
  return isWheelMinusSign(value[0] ?? '')
}

function normalizeWheelInput(value: string, locale: string): string {
  // Case follows the locale used to generate the wheel's labels, not the
  // browser's default locale. Fold case before discarding marks so Turkish
  // dotted I (I + combining dot after NFKD) stays distinct from dotless I.
  return value
    .normalize('NFKD')
    .toLocaleLowerCase(locale)
    // Greek lowercase sigma is contextual: a partial uppercase word may
    // end in final sigma (ς) even when the complete label uses σ there.
    // Treat both forms as the same letter for caseless prefix matching.
    .replace(/ς/gu, 'σ')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function nearestIndex(indexes: readonly number[], currentIndex: number): number {
  if (currentIndex < 0) return indexes[0] ?? -1
  return indexes.reduce((nearest, index) => (
    Math.abs(index - currentIndex) < Math.abs(nearest - currentIndex) ? index : nearest
  ), indexes[0] ?? -1)
}

function isWheelInputCharacter(value: string): boolean {
  return Array.from(value).length === 1 && /[\p{L}\p{N}]/u.test(value)
}

function findOptionFromEvent(event: MouseEvent, root: HTMLElement): HTMLElement | null {
  if (typeof event.composedPath === 'function') {
    for (const entry of event.composedPath()) {
      if (entry === root) break
      const candidate = entry as HTMLElement
      if (candidate?.classList?.contains?.('sdp-wheel__option')) return candidate
    }
  }

  let current = event.target as (HTMLElement & { parentElement?: HTMLElement | null }) | null
  while (current && current !== root) {
    if (current.classList?.contains('sdp-wheel__option')) return current
    current = current.parentElement ?? null
  }
  return null
}

function wheelItemsEqual(left: readonly WheelItem[], right: readonly WheelItem[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (!a || !b || a.value !== b.value || a.label !== b.label || a.numericLabel !== b.numericLabel
      || Boolean(a.disabled) !== Boolean(b.disabled)) return false
  }
  return true
}

function normalizeItemHeight(value: number | undefined): number {
  return Number.isFinite(value) && (value ?? 0) > 0
    ? Math.min(200, Math.max(16, value as number))
    : 40
}

export function normalizeVisibleItems(value: number | undefined): number {
  const raw = Math.trunc(value ?? 3)
  const finite = Number.isFinite(raw) ? raw : 3
  const count = Math.min(15, Math.max(3, finite))
  return count % 2 === 0 ? Math.min(15, count + 1) : count
}

function nearestEnabledSourceIndex(
  items: readonly WheelItem[],
  start: number,
  loop: boolean,
): number {
  if (!items.length) return -1
  const clamped = Math.min(items.length - 1, Math.max(0, start))
  if (!items[clamped]?.disabled) return clamped

  for (let distance = 1; distance < items.length; distance += 1) {
    const before = loop ? positiveModulo(clamped - distance, items.length) : clamped - distance
    const after = loop ? positiveModulo(clamped + distance, items.length) : clamped + distance
    if (before >= 0 && before < items.length && !items[before]?.disabled) return before
    if (after >= 0 && after < items.length && !items[after]?.disabled) return after
  }
  return -1
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor
}
