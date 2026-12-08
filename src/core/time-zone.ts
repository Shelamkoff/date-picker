// Explicit Node.js TZ is the authoritative default-zone setting and can
// change synchronously. In browsers and when TZ is unset, keep the platform
// lookup rather than guessing a zone from a handful of UTC offsets.
type NodeRuntime = {
  readonly release?: { readonly name?: string }
  readonly versions?: { readonly node?: string }
  readonly env?: { readonly TZ?: string }
}
const runtime = globalThis as typeof globalThis & { process?: NodeRuntime }
let cachedSetting: string | undefined
let cachedZone: string | undefined

export function currentTimeZone(): string | undefined {
  const process = runtime.process
  const setting = process?.release?.name === 'node' && process.versions?.node ? process.env?.TZ : undefined
  if (typeof setting === 'string' && setting.length > 0) {
    if (setting === cachedSetting && cachedZone !== undefined) return cachedZone
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
    cachedSetting = setting
    cachedZone = zone
    return zone
  }
  cachedSetting = undefined
  cachedZone = undefined
  return new Intl.DateTimeFormat().resolvedOptions().timeZone
}
