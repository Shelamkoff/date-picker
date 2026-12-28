interface Pending<T> {
  readonly value: T
  next: Pending<T> | null
}

/** Synchronous FIFO delivery. Nested publications are queued, and delivered
 * payloads are unlinked immediately instead of accumulating until dispatch ends. */
export class NotificationQueue<T> {
  #head: Pending<T> | null = null
  #tail: Pending<T> | null = null
  #draining = false
  readonly #deliver: (value: T) => void

  constructor(deliver: (value: T) => void) {
    this.#deliver = deliver
  }

  publish(value: T): void {
    const node: Pending<T> = { value, next: null }
    if (this.#tail) this.#tail.next = node
    else this.#head = node
    this.#tail = node
    if (this.#draining) return

    this.#draining = true
    try {
      while (this.#head !== null) {
        const pending = this.#head
        this.#head = pending.next
        if (!this.#head) this.#tail = null
        pending.next = null
        this.#deliver(pending.value)
      }
    } finally {
      // Preserve the existing exception contract: discard unprocessed
      // notifications if a subscriber throws, then allow future publications.
      this.#head = this.#tail = null
      this.#draining = false
    }
  }
}

// A disposer belongs to one registration. Detach it on removal so that a
// retained handle neither owns the controller nor deletes a later registration.
function disposer(remove: (() => void) | undefined): () => void {
  return () => {
    remove?.()
    remove = undefined
  }
}

// Capture a registration cutoff when publishing. Queued notifications do not
// retain removed listeners or leak into a later subscription of the same function.
export class ListenerQueue<L, E> {
  readonly #listeners = new Map<L, { stop: () => void; sequence: number }>()
  readonly #queue: NotificationQueue<{ event: E; cutoff: number }>
  #sequence = 0

  constructor(deliver: (listener: L, event: E) => void) {
    this.#queue = new NotificationQueue(({ event, cutoff }) => {
      for (const [listener, registration] of [...this.#listeners]) {
        if (registration.sequence > cutoff) break
        deliver(listener, event)
      }
    })
  }

  get size(): number { return this.#listeners.size }

  subscribe(listener: L): () => void {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function')
    const existing = this.#listeners.get(listener)
    if (existing) return existing.stop
    const stop = disposer(() => { this.#listeners.delete(listener) })
    this.#listeners.set(listener, { stop, sequence: ++this.#sequence })
    return stop
  }

  publish(event: E): void {
    this.#queue.publish({ event, cutoff: this.#sequence })
  }
}
