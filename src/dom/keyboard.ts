export function shouldIgnoreKey(event: KeyboardEvent): boolean {
  // At composition boundaries some IMEs clear isComposing before keydown.
  return event.defaultPrevented || event.isComposing || event.keyCode === 229
}
