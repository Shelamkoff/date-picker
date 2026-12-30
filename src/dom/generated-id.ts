// Generated ARIA targets share document-wide counters across package copies,
// but their names must also avoid IDs already present in the containing tree.
interface IdGroup {
  readonly ids?: readonly string[]
  readonly prefixes?: readonly string[]
}

const prospectiveTrees = new WeakMap<Node, readonly ParentNode[]>()

function idTrees(host: HTMLElement | Document): readonly ParentNode[] {
  const root = host.getRootNode() as Node & ParentNode
  const prospective = prospectiveTrees.get(root)
  if (prospective) return [root, ...prospective]
  // An ordinary detached tree may later be inserted into its owner document.
  // A shadow root already has its own independent ID namespace.
  return root.nodeType !== 9 && !(root.nodeType === 11 && 'host' in root) && host.ownerDocument
    ? [root, host.ownerDocument] : [root]
}

/** A widget built off-tree can also check the tree it will be mounted into. */
export function withGeneratedIdScope<T>(subtree: HTMLElement, host: HTMLElement, create: () => T): T {
  const root = subtree.getRootNode()
  const previous = prospectiveTrees.get(root)
  prospectiveTrees.set(root, idTrees(host))
  try { return create() }
  finally {
    if (previous) prospectiveTrees.set(root, previous)
    else prospectiveTrees.delete(root)
  }
}

export function nextGeneratedId(
  host: HTMLElement | Document,
  key: symbol,
  names: (id: number) => IdGroup,
  reserved?: string,
): number {
  const document = host.ownerDocument ?? host as Document
  const registry = document as Document & { [key: symbol]: number | undefined }
  const trees = idTrees(host)
  let id = registry[key] ?? 0
  if (!Number.isSafeInteger(id) || id < 0 || id >= Number.MAX_SAFE_INTEGER) id = 0
  for (;;) {
    id = id >= Number.MAX_SAFE_INTEGER ? 1 : id + 1
    const { ids = [], prefixes = [] } = names(id)
    // These are library-generated names, never interpolated host strings.
    const selector = [...ids.map(name => `[id="${name}"]`), ...prefixes.map(prefix => `[id^="${prefix}"]`)].join(',')
    if ((!reserved || (!ids.includes(reserved) && !prefixes.some(prefix => reserved.startsWith(prefix))))
      && !trees.some(tree => (tree.nodeType === 1 && (tree as Element).matches(selector)) || tree.querySelector(selector))) {
      registry[key] = id
      return id
    }
  }
}
