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
interface TimeZoneState {
  readonly key: string | undefined
  readonly zone: string | undefined
}
let cachedState: TimeZoneState | undefined

export function currentTimeZoneState(): TimeZoneState {
  const process = runtime.process
  const setting = process?.release?.name === 'node' && process.versions?.node ? process.env?.TZ : undefined
  if (typeof setting === 'string' && setting.length > 0) {
    if (setting === cachedSetting && cachedState !== undefined) return cachedState
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
    cachedSetting = setting
    // Distinct POSIX TZ settings can have different offsets while Intl
    // reports undefined (or the same canonical zone). Keep their identity.
    cachedState = { key: 'node:' + setting, zone }
    return cachedState
  }
  cachedSetting = undefined
  cachedState = undefined
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
  return { key: zone === undefined ? undefined : 'platform:' + zone, zone }
}
