/**
 * Observe an interaction from each enclosing tree. An outside listener on
 * Document cannot see the internal path of a closed shadow root, so delegate
 * an ambiguous host hit to the listener inside that root.
 */
export function listenTreeEvent<K extends keyof GlobalEventHandlersEventMap>(
  element: HTMLElement,
  type: K,
  callback: (event: GlobalEventHandlersEventMap[K], inside: boolean) => void,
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
  const handled = new WeakSet<Event>()
  let active = true
  const deliver = (event: Event, inside: boolean): void => {
    if (!active || handled.has(event)) return
    handled.add(event)
    queueMicrotask(() => handled.delete(event))
    callback(event as GlobalEventHandlersEventMap[K], inside)
  }
  const cleanups = scopes.map(({ target, innerHost: boundary }) => {
    const listener = (event: Event): void => {
      if (!active || handled.has(event)) return
      const path = event.composedPath()
      if (path.includes(element)) { deliver(event, true); return }
      if (boundary && path.includes(boundary)) {
        // If the event really hit the host itself, it never enters the
        // inner scope. Resolve that case once dispatch has finished.
        queueMicrotask(() => deliver(event, false))
        return
      }
      deliver(event, false)
    }
    target.addEventListener(type, listener, true)
    return () => target.removeEventListener(type, listener, true)
  })
  return () => {
    if (!active) return
    active = false
    for (const cleanup of cleanups) cleanup()
  }
}
