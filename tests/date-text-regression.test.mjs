import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDateText, formatDateText, parseSelectionText, normalizeTimeValue, parsePeriodValue } from '../dist/core/index.js'
test('date text uses local civil dates and rejects invalid days', () => {
  const date = parseDateText('2024-02-29', 'iso')
  assert.equal(formatDateText(date, 'iso'), '2024-02-29')
  assert.equal(formatDateText(parseDateText('29.02.2024', 'dmy'), 'iso'), '2024-02-29')
  assert.equal(formatDateText(parseDateText('02/29/2024', 'mdy'), 'iso'), '2024-02-29')
  assert.equal(parseDateText('2023-02-29', 'iso'), undefined)
  assert.equal(parseDateText('2024-04-31', 'iso'), undefined)
  assert.equal(parseDateText('2024-01-01T10:00', 'iso'), undefined)
})
test('date ranges and time/period normalization are public core APIs', () => {
  const range = parseSelectionText('2024-02-28 – 2024-03-01', 'iso', 'range')
  assert.equal(formatDateText(range.start,'iso'), '2024-02-28')
  assert.equal(formatDateText(range.end,'iso'), '2024-03-01')
  assert.equal(normalizeTimeValue('09:31',{minuteStep:15}), '09:30')
  assert.equal(normalizeTimeValue('08:00',{minTime:'09:15'}), '09:15')
  assert.throws(()=>normalizeTimeValue('25:00'),RangeError)
  assert.equal(parsePeriodValue('2/2024','month'), '2024-02')
  assert.equal(parsePeriodValue('2024','year'), '2024')
  assert.equal(parsePeriodValue('2024-13','month'), null)
})

test('date text preserves DST folds and represents date-only midnight gaps', () => {
  const previousZone = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    const prior = new Date('2024-11-03T06:30:00Z')
    assert.equal(parseDateText('2024-11-03T01:45','iso',true,prior).toISOString(),'2024-11-03T06:45:00.000Z')
    assert.equal(parseDateText('2024-03-10T02:30','iso',true),undefined)
    process.env.TZ = 'America/Sao_Paulo'
    assert.equal(formatDateText(parseDateText('2018-11-04','iso'),'iso'),'2018-11-04')
    assert.equal(parseDateText('2018-11-04T00:00','iso',true),undefined)
    process.env.TZ = 'Pacific/Apia'
    assert.equal(parseDateText('2011-12-30','iso'),undefined)
    assert.throws(()=>formatDateText(new Date(NaN),'iso'),RangeError)
  } finally {
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
  }
})

test('shared editable date bounds intersect the four-digit text domain', async () => {
  const { resolveDateTextBounds, localDate } = await import('../dist/core/index.js')
  const bounds = resolveDateTextBounds({ minDate: localDate(-5, 0, 1), maxDate: localDate(10001, 0, 1) }, true)
  assert.equal(bounds.minDate.getFullYear(), 0)
  assert.equal(bounds.maxDate.getFullYear(), 9999)
  assert.throws(() => resolveDateTextBounds({ minDate: localDate(10000, 0, 1) }), RangeError)
  assert.throws(() => resolveDateTextBounds({ maxDate: new Date(NaN) }), RangeError)
})

test('typed repeated local minutes resolve only occurrences inside the time bounds', async () => {
  const { normalizeBounds } = await import('../dist/core/index.js')
  const previousZone = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    const early = new Date('2024-11-03T05:30:00Z')
    const lateOnly = normalizeBounds(new Date('2024-11-03T06:00:00Z'), new Date('2024-11-03T06:59:00Z'), true)
    assert.equal(parseDateText('2024-11-03T01:45','iso',true,null,lateOnly).toISOString(),'2024-11-03T06:45:00.000Z')
    assert.equal(parseDateText('2024-11-03T01:45','iso',true,early,lateOnly).toISOString(),'2024-11-03T06:45:00.000Z')
    assert.equal(parseDateText('2024-11-03T02:15','iso',true,null,lateOnly),undefined)
    const earlyOnly = normalizeBounds(new Date('2024-11-03T05:00:00Z'),new Date('2024-11-03T05:59:00Z'),true)
    assert.equal(parseDateText('2024-11-03T01:45','iso',true,new Date('2024-11-03T06:30:00Z'),earlyOnly).toISOString(),'2024-11-03T05:45:00.000Z')
  } finally {
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
  }
})

test('date-only input bounds keep the final printable day regardless of the minimum time', async () => {
  const { resolveDateTextBounds, localDate } = await import('../dist/core/index.js')
  const minDate = localDate(9999, 11, 31, 12, 30)
  const bounds = resolveDateTextBounds({ minDate })
  assert.equal(formatDateText(bounds.minDate, 'iso'), '9999-12-31')
  assert.equal(bounds.minDate.getTime(), bounds.maxDate.getTime())
  assert.equal(resolveDateTextBounds({ minDate }, true).minDate.getTime(), minDate.getTime())
  assert.equal(minDate.getHours(), 12)
})

test('pasted date lists with long whitespace do not stall the input parser', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  // Bound the regression in a child process because parsing is synchronous.
  const core = new URL('../dist/core/index.js', import.meta.url).href
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import { parseSelectionText, formatDateText } from ${JSON.stringify(core)}
    const padding = ' '.repeat(120_000)
    const dates = parseSelectionText('2024-02-28, 2024-02-29' + padding, 'iso', 'multiple')
    assert.deepEqual(dates.map(date => formatDateText(date, 'iso')), ['2024-02-28', '2024-02-29'])
    assert.equal(parseSelectionText('2024-02-28' + padding + 'invalid', 'iso', 'range'), undefined)
  `], { timeout: 5000 })
})

test('editable bounds validate and clone the first values returned by accessors', async () => {
  const { resolveDateTextBounds } = await import('../dist/core/index.js')
  const min = new Date(2026, 4, 5)
  const max = new Date(2026, 4, 9)
  let reads = 0
  const result = resolveDateTextBounds({
    get minDate() { return ++reads === 1 ? min : null },
    get maxDate() { return max },
    label: 'period',
  })
  assert.equal(result.minDate.getTime(), min.getTime())
  assert.notEqual(result.minDate, min)
  assert.equal(result.label, 'period')
  assert.equal(reads, 1)
})

test('editable bounds are captured before copying other option values', async () => {
  const { resolveDateTextBounds } = await import('../dist/core/index.js')
  const label = Symbol('label')
  const source = Object.create({ minDate: new Date(2026, 4, 5) })
  Object.defineProperty(source, label, {
    enumerable: true,
    get() { this.minDate.setDate(1); return 'period' },
  })
  const result = resolveDateTextBounds(source)
  assert.equal(result[label], 'period')
  assert.equal(result.minDate.getDate(), 5)
  assert.equal(source.minDate.getDate(), 1)
})

test('date text uses the same local instant as the picker when Date methods are shadowed', () => {
  const local = new Date(2024, 1, 29, 13, 45)
  local.getFullYear = () => 2023
  local.getMinutes = () => 0
  assert.equal(formatDateText(local, 'iso', true), '2024-02-29T13:45')
})
