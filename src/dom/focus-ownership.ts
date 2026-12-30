// Retiring a focused control can synchronously run a host blur listener.
// Observe the actual surviving focus through each enclosing shadow boundary,
// without inspecting another document or leaving open-lifetime listeners.
export function observeRetiringFocus(owner: HTMLElement, active: Element | null): { lost: () => boolean; release: () => void } | null {
  const document = owner.ownerDocument
  if (!active || !document.hasFocus()) return null
  let node = owner.getRootNode()
  if (!('activeElement' in node) || node.activeElement !== active) return null
  const scopes: Array<{ root: Document | ShadowRoot; before: Element | null }> = []
  for (;;) {
    const root = node as Document | ShadowRoot
    scopes.push({ root, before: root.activeElement })
    if (!('host' in root)) break
    node = root.host.getRootNode()
  }
  let redirected: { root: Document | ShadowRoot; element: Element } | undefined
  const rememberFocus = (event: Event): void => {
    const root = event.currentTarget as Document | ShadowRoot
    const element = root.activeElement
    if (element && element === event.target) redirected = { root, element }
  }
  const attached: Array<Document | ShadowRoot> = []
  const release = (): void => {
    const errors: unknown[] = []
    for (const root of attached.splice(0)) {
      try { root.removeEventListener('focusin', rememberFocus, true) }
      catch (error) { errors.push(error) }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'Picker focus capture cleanup failed')
  }
  try {
    for (const { root } of scopes) {
      attached.push(root)
      root.addEventListener('focusin', rememberFocus, true)
    }
  } catch (error) {
    try { release() }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Picker focus capture setup failed') }
    throw error
  }
  return {
    lost: () => document.hasFocus()
      && !(redirected && redirected.root.activeElement === redirected.element)
      && scopes.every(({ root, before }, index) => {
        const focused = root.activeElement
        return !focused || focused === document.body || focused === document.documentElement
          || (index > 0 && focused === before)
      }),
    release,
  }
}

/** Capture the current focus owner before queuing initial popup focus.
 * Comparing enclosing scopes also detects a transfer within an outer
 * closed shadow tree, even when the document's retargeted host is unchanged.
 */
export function captureFocusOwner(owner: HTMLElement): () => boolean {
  const document = owner.ownerDocument
  const initialRoot = owner.getRootNode()
  const focused = document.hasFocus()
  const scopes: Array<{ root: Document | ShadowRoot; before: Element | null }> = []
  let node = initialRoot
  while ('activeElement' in node) {
    const root = node as Document | ShadowRoot
    scopes.push({ root, before: root.activeElement })
    if (!('host' in root)) break
    node = root.host.getRootNode()
  }
  if (!scopes.some(scope => scope.root === document)) scopes.push({ root: document, before: document.activeElement })
  return () => owner.getRootNode() === initialRoot && document.hasFocus() === focused
    && scopes.every(({ root, before }) => root.activeElement === before)
}
