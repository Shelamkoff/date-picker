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
