/** A picker which has received the current native form submit event. */
export interface FormSubmitParticipant {
  readonly input: HTMLInputElement
  belongsTo(form: HTMLFormElement): boolean
  commit(): boolean
  needsCommit(): boolean
}

type ParticipantReference = { deref(): FormSubmitParticipant | undefined }

interface SubmitTransaction {
  readonly references: ParticipantReference[]
  readonly seen: WeakSet<FormSubmitParticipant>
  readonly listenerSeen: WeakSet<FormSubmitParticipant>
  readonly Reference: WeakRefConstructor | undefined
  readonly validateNative: boolean
  remaining: number
}

interface DocumentSubmitState {
  readonly events: WeakMap<Event, SubmitTransaction>
  readonly activeForms: WeakSet<HTMLFormElement>
  readonly bindings: Set<ParticipantReference>
}

const SUBMIT_STATE_KEY = Symbol.for('@shelamkoff/date-picker/form-submit-state')
// Do not count ordinary first-pass fields. Only additional reconciliations
// caused by a host callback consume this per-submission budget.
const MAX_REVALIDATIONS = 64

function stateFor(document: Document): DocumentSubmitState {
  const owner = document as Document & { [SUBMIT_STATE_KEY]?: DocumentSubmitState }
  return owner[SUBMIT_STATE_KEY] ??= { events: new WeakMap(), activeForms: new WeakSet(), bindings: new Set() }
}

function referenceFor(
  participant: FormSubmitParticipant,
  Reference: WeakRefConstructor | undefined,
): ParticipantReference {
  return Reference ? new Reference(participant) : { deref: () => participant }
}

/** Live picker bindings in one owner document, released on destruction. */
export function registerFormSubmitParticipant(document: Document, participant: FormSubmitParticipant): () => void {
  const state = stateFor(document)
  const reference = referenceFor(participant, typeof WeakRef === 'function' ? WeakRef : undefined)
  state.bindings.add(reference)
  return () => { state.bindings.delete(reference) }
}

function sameFormBindings(state: DocumentSubmitState, form: HTMLFormElement): Set<FormSubmitParticipant> {
  const result = new Set<FormSubmitParticipant>()
  for (const reference of state.bindings) {
    const participant = reference.deref()
    if (!participant) state.bindings.delete(reference)
    else if (participant.belongsTo(form)) result.add(participant)
  }
  return result
}

function addParticipant(transaction: SubmitTransaction, participant: FormSubmitParticipant): void {
  if (transaction.seen.has(participant)) return
  transaction.seen.add(participant)
  transaction.references.push(referenceFor(participant, transaction.Reference))
}

function trackParticipant(
  state: DocumentSubmitState,
  event: Event,
  form: HTMLFormElement,
  participant: FormSubmitParticipant,
): SubmitTransaction {
  let transaction = state.events.get(event)
  // Native requestSubmit creates a fresh event. A reused synthetic event
  // must not inherit the previous dispatch's participants or budget.
  if (!transaction || transaction.listenerSeen.has(participant)) {
    const submitter = (event as SubmitEvent).submitter
    const Reference = typeof WeakRef === 'function' ? WeakRef : undefined
    const created: SubmitTransaction = {
      references: [], seen: new WeakSet(), listenerSeen: new WeakSet(), Reference,
      validateNative: !form.noValidate && !(submitter && 'formNoValidate' in submitter && submitter.formNoValidate),
      remaining: MAX_REVALIDATIONS,
    }
    state.events.set(event, created)
    transaction = created
    function release(): void {
      created.references.length = 0
      if (state.events.get(event) === created) state.events.delete(event)
    }
    // A native click may run microtasks between its event listeners. Weak
    // references avoid retaining a widget if the host retains that event.
    // On platforms without WeakRef, release the short-lived strong list
    // after dispatch using one task if the microtask still sees it active.
    queueMicrotask(() => {
      if (event.eventPhase === 0) release()
      else if (!Reference) setTimeout(release, 0)
    })
  }
  transaction.listenerSeen.add(participant)
  addParticipant(transaction, participant)
  return transaction
}

function activeParticipants(transaction: SubmitTransaction, form: HTMLFormElement): FormSubmitParticipant[] {
  return transaction.references.flatMap(reference => {
    const participant = reference.deref()
    return participant?.belongsTo(form) ? [participant] : []
  })
}

/** Keep the existing capture-listener order, but reconcile any new drafts
 * created by a callback in visited or newly associated picker bindings.
 * Ordinary later bindings still get their own first pass. */
export function reconcilePickerSubmit(
  document: Document,
  event: Event,
  form: HTMLFormElement,
  participant: FormSubmitParticipant,
): void {
  const state = stateFor(document)
  if (state.activeForms.has(form)) {
    event.preventDefault()
    return
  }
  const transaction = trackParticipant(state, event, form, participant)
  state.activeForms.add(form)
  const reject = (failed: FormSubmitParticipant): false => {
    event.preventDefault()
    failed.input.reportValidity()
    return false
  }
  const attempt = (current: FormSubmitParticipant): boolean => {
    if (!current.belongsTo(form)) return true
    const before = sameFormBindings(state, form)
    const accepted = current.commit()
    // A callback can synchronously mount a picker or move one into this
    // form after the browser has passed its ordinary capture listener.
    // Discover only fields newly associated during this commit, so fields
    // already in the form retain their ordinary first-pass listener order.
    for (const binding of sameFormBindings(state, form)) {
      if (!before.has(binding)) addParticipant(transaction, binding)
    }
    if (accepted || !current.belongsTo(form) || current.input.matches(':disabled') || current.input.readOnly) return true
    return reject(current)
  }
  try {
    if (!attempt(participant)) return
    while (!event.defaultPrevented) {
      const visited = activeParticipants(transaction, form)
      const pending = visited.find(current => current.needsCommit())
      if (!pending) {
        // Native validation saw the raw text before submit. Reconciliation
        // or a subsequent callback may invalidate an earlier participant.
        const invalid = transaction.validateNative
          ? visited.find(current => current.input.willValidate && !current.input.validity.valid)
          : undefined
        if (invalid) reject(invalid)
        return
      }
      if (transaction.remaining === 0) {
        event.preventDefault()
        return
      }
      transaction.remaining--
      if (!attempt(pending)) return
    }
  } catch (error) { event.preventDefault(); throw error }
  finally { state.activeForms.delete(form) }
}
