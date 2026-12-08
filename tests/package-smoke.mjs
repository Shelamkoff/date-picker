import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const temporary = await mkdtemp(resolve(tmpdir(), 'date-picker-consumer-'))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

try {
  const packed = JSON.parse(execFileSync(npm, [
    'pack', '--json', '--ignore-scripts', '--pack-destination', temporary,
  ], { cwd: root, encoding: 'utf8' }))[0]
  const paths = new Set(packed.files.map(file => file.path))
  for (const entry of ['dist/index.js', 'dist/index.d.ts', 'dist/core.js', 'dist/core.d.ts', 'src/style.css', 'LICENSE', 'README.md']) {
    assert.ok(paths.has(entry), `Package missing ${entry}`)
  }
  assert.ok(![...paths].some(path => /^(tests|node_modules|layout-audit)\//.test(path)))

  const consumer = resolve(temporary, 'consumer')
  await mkdir(consumer)
  await writeFile(resolve(consumer, 'package.json'), JSON.stringify({ name: 'date-picker-consumer', private: true, type: 'module' }))
  execFileSync(npm, ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', resolve(temporary, packed.filename)], {
    cwd: consumer, stdio: 'pipe',
  })
  await writeFile(resolve(consumer, 'smoke.mjs'), `
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { DatePicker, CalendarDatePicker, createDatePickerWidget, TimePicker, PeriodPicker, createPeriodPicker, createDatePickerInput } from '@shelamkoff/date-picker'
import { createDatePicker, CalendarSelectionController } from '@shelamkoff/date-picker/core'
assert.equal(typeof globalThis.document, 'undefined')
assert.equal(typeof DatePicker, 'function')
assert.equal(typeof CalendarDatePicker, 'function')
assert.equal(typeof createDatePickerWidget, 'function')
for (const api of [TimePicker, PeriodPicker, createPeriodPicker, createDatePickerInput]) assert.equal(typeof api, 'function')
const wheel = createDatePicker({ now: () => new Date(2026, 10, 7) })
assert.equal(wheel.value, null)
wheel.open()
assert.equal(wheel.select('day', 8), true)
assert.equal(wheel.value.getDate(), 8)
const calendar = new CalendarSelectionController({ mode: 'range' })
calendar.select(new Date(2026, 10, 7))
calendar.select(new Date(2026, 10, 10))
assert.equal(calendar.value.end.getDate(), 10)
const require = createRequire(import.meta.url)
assert.match(readFileSync(require.resolve('@shelamkoff/date-picker/style.css'), 'utf8'), /sdp-datepicker/)
`)
  execFileSync(process.execPath, ['smoke.mjs'], { cwd: consumer, stdio: 'inherit' })

  await writeFile(resolve(consumer, 'core.mts'), `
import { createDatePicker, CalendarSelectionController, type CalendarRange } from '@shelamkoff/date-picker/core'
const controller = createDatePicker({ minuteStep: 5 })
const value: Date | null = controller.value
const range: CalendarRange = { start: value, end: null }
new CalendarSelectionController({ mode: 'range' }, range)
`)
  await writeFile(resolve(consumer, 'dom.mts'), `
import { DatePicker, CalendarDatePicker, createDatePickerWidget, TimePicker, PeriodPicker, createPeriodPicker, createDatePickerInput } from '@shelamkoff/date-picker'
const host = document.createElement('div')
new DatePicker(host, { minuteStep: 5 }).update({ value: null })
new CalendarDatePicker(host, { mode: 'range' }).setValue({ start: null, end: null })
createDatePickerWidget(host, { view: 'calendar', mode: 'multiple', months: 2, monthYearNavigation: true }).destroy()
new TimePicker(host, { value: '09:30' }).destroy()
new PeriodPicker(host, { value: '2026-07' }).destroy()
createPeriodPicker(host, { precision: 'year', view: 'wheel' }).destroy()
createDatePickerInput(host, { view: 'time', value: '09:30' }).destroy()
// @ts-expect-error Selection mode must be supported.
new CalendarDatePicker(host, { mode: 'invalid' })
`)
  const compiler = resolve(root, 'node_modules/typescript/bin/tsc')
  for (const [entry, lib] of [['core.mts', 'ES2022'], ['dom.mts', 'ES2022,DOM,DOM.Iterable']]) {
    execFileSync(process.execPath, [compiler, '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'ES2022', '--lib', lib, entry], {
      cwd: consumer, stdio: 'inherit',
    })
  }
  const metadata = JSON.parse(await readFile(resolve(consumer, 'node_modules/@shelamkoff/date-picker/package.json'), 'utf8'))
  assert.deepEqual(metadata.dependencies ?? {}, {})
  assert.equal(metadata.name, '@shelamkoff/date-picker')
  assert.equal(metadata.version, packed.version)
  assert.equal(metadata.publishConfig?.access, 'public')
  assert.equal(metadata.publishConfig?.registry, 'https://registry.npmjs.org/')

  // Preserve the very same archive installed by the isolated consumer smoke
  // test, not a second archive produced by a later build.
  const artifactDir = process.env.RELEASE_PACKAGE_DIR
  if (artifactDir) {
    const revision = process.env.GITHUB_SHA ?? ''
    assert.match(revision, /^[a-f0-9]{40}$/, 'Release archive requires an exact GitHub revision')
    const archive = resolve(temporary, packed.filename)
    const bytes = await readFile(archive)
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
    assert.equal(integrity, packed.integrity, 'Archive integrity differs from npm pack metadata')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const output = resolve(artifactDir)
    await mkdir(output, { recursive: true })
    await copyFile(archive, resolve(output, packed.filename))
    await writeFile(resolve(output, 'SHA256SUMS'), sha256 + '  ' + packed.filename + '\n')
    await writeFile(resolve(output, 'release.json'), JSON.stringify({
      name: metadata.name, version: metadata.version, revision,
      filename: packed.filename, integrity, sha256,
    }, null, 2) + '\n')
  }
  console.log(JSON.stringify({ name: packed.name, version: packed.version, files: paths.size,
    packedBytes: packed.size, unpackedBytes: packed.unpackedSize, runtimeDependencies: 0,
    ssrImports: 'passed', coreTypesWithoutDOM: 'passed', widgetTypes: 'passed', cssExport: 'passed' }))
} finally {
  await rm(temporary, { recursive: true, force: true })
}
