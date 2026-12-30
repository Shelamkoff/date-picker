/**
 * Observe an interaction from each enclosing tree. An outside listener on
 * Document cannot see the internal path of a closed shadow root, so delegate
 * an ambiguous host hit to the listener inside that root.
 */
export function listenTreeEvent<K extends keyof GlobalEventHandlersEventMap>(
  element: HTMLElement,
  type: K,
  callback: (event: GlobalEventHandlersEventMap[K], inside: boolean) => void,
  captureCurrent?: () => () => boolean,
): () => void {
  const scopes: Array<{ target: Node; innerHost: Element | null }> = []
  let root = element.getRootNode()
  let innerHost: Element | null = null
  for (;;) {
    scopes.push({ target: root, innerHost })
    if (!('host' in root) || root.nodeType !== 11) break
    innerHost = (root as ShadowRoot).host
    root = innerHost.getRootNode()
  }
  if (root !== element.ownerDocument) scopes.push({ target: element.ownerDocument, innerHost: null })
  type Dispatch = {
    delivered: boolean
    ambiguous: boolean
    isCurrent: (() => boolean) | undefined
    task: ReturnType<typeof setTimeout> | undefined
  }
  const view = element.ownerDocument.defaultView
  const setTask = (run: () => void) => view ? view.setTimeout(run, 0) : setTimeout(run, 0)
  const clearTask = (handle: ReturnType<typeof setTimeout>) => {
    if (view) view.clearTimeout(handle)
    else clearTimeout(handle)
  }
  const pending = new Map<Event, Dispatch>()
  let active = true
  const current = (event: Event, dispatch: Dispatch) => active && pending.get(event) === dispatch
  const finish = (event: Event, dispatch: Dispatch): void => {
    if (!current(event, dispatch)) return
    pending.delete(event)
    if (!dispatch.delivered && dispatch.ambiguous && event.eventPhase === 0 && (dispatch.isCurrent?.() ?? true)) {
      callback(event as GlobalEventHandlersEventMap[K], false)
    }
  }
  const track = (event: Event): Dispatch => {
    const existing = pending.get(event)
    if (existing) return existing
    const dispatch: Dispatch = { delivered: false, ambiguous: false, isCurrent: undefined, task: undefined }
    pending.set(event, dispatch)
    queueMicrotask(() => {
      if (!current(event, dispatch)) return
      // Trusted events can run microtasks between native capture listeners.
      // Resolve an ambiguous host hit, and retire the dedup record, only
      // after dispatch. Ordinary synchronous dispatch needs no timer.
      if (event.eventPhase === 0) { finish(event, dispatch); return }
      const handle = setTask(() => { dispatch.task = undefined; finish(event, dispatch) })
      if (current(event, dispatch)) dispatch.task = handle
      else clearTask(handle)
    })
    return dispatch
  }
  const deliver = (event: Event, dispatch: Dispatch, inside: boolean): void => {
    dispatch.delivered = true
    callback(event as GlobalEventHandlersEventMap[K], inside)
  }
  const cleanups = scopes.map(({ target, innerHost: boundary }) => {
    const listener = (event: Event): void => {
      if (!active) return
      const dispatch = track(event)
      if (dispatch.delivered) return
      const path = event.composedPath()
      if (path.includes(element)) { deliver(event, dispatch, true); return }
      if (boundary && path.includes(boundary)) {
        if (!dispatch.ambiguous) {
          dispatch.ambiguous = true
          dispatch.isCurrent = captureCurrent?.()
        }
        // A deeper capture scope can still resolve the actual path.
        return
      }
      deliver(event, dispatch, false)
    }
    target.addEventListener(type, listener, true)
    return () => target.removeEventListener(type, listener, true)
  })
  return () => {
    if (!active) return
    active = false
    for (const dispatch of pending.values()) if (dispatch.task !== undefined) clearTask(dispatch.task)
    pending.clear()
    for (const cleanup of cleanups) cleanup()
  }
}

/** Scroll never crosses a shadow boundary. Observe only containing scrollers
 * in every enclosing shadow tree, alongside the widget's viewport listener. */
export function listenShadowAncestorScroll(element: HTMLElement, callback: () => void): () => void {
  const cleanups: Array<() => void> = []
  let anchor: Node = element
  let root = anchor.getRootNode()
  while ('host' in root && root.nodeType === 11) {
    const shadow = root as ShadowRoot
    const localAnchor = anchor
    const onScroll = (event: Event): void => {
      if ((event.target as Node | null)?.contains(localAnchor)) callback()
    }
    shadow.addEventListener('scroll', onScroll, { capture: true, passive: true })
    cleanups.push(() => shadow.removeEventListener('scroll', onScroll, true))
    anchor = shadow.host
    root = anchor.getRootNode()
  }
  return () => { for (const cleanup of cleanups) cleanup() }
}
