import test from 'node:test'
import assert from 'node:assert/strict'
import { civilDayNumber, civilDayParts, civilWeekday, shiftCalendarMonth } from '../dist/core/index.js'

function generator(seed) {
  let state = seed >>> 0
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }
}
const min = BigInt(Number.MIN_SAFE_INTEGER), max = BigInt(Number.MAX_SAFE_INTEGER)
const width = max - min + 1n
function safeInteger(next) {
  return Number(((BigInt(next()) << 32n) | BigInt(next())) % width + min)
}
function floorDiv(a, b) { return a < 0n ? (a - b + 1n) / b : a / b }
function mod(a, b) { return ((a % b) + b) % b }

test('civil ordinals round-trip across the full safe integer domain', () => {
  const next = generator(0x731d49af)
  for (let i = 0; i < 50_000; i++) {
    const ordinal = safeInteger(next)
    const parts = civilDayParts(ordinal)
    assert.equal(civilDayNumber(parts.year, parts.month, parts.day), ordinal, 'ordinal ' + ordinal)
    assert.equal(civilWeekday(ordinal), Number(mod(BigInt(ordinal) + 4n, 7n)))
  }
})

test('civil date arithmetic agrees with the independent native UTC calendar throughout Date range', () => {
  const next = generator(0xd101c004)
  for (let i = 0; i < 30_000; i++) {
    const ordinal = next() % 200_000_001 - 100_000_000
    const date = new Date(ordinal * 86_400_000)
    assert.deepEqual(civilDayParts(ordinal), { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() })
    assert.equal(civilDayNumber(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()), ordinal)
    assert.equal(civilWeekday(ordinal), date.getUTCDay())
  }
})

test('month shifts agree with exact BigInt arithmetic including large canceling operands', () => {
  const next = generator(0xfddab349)
  for (let i = 0; i < 30_000; i++) {
    const year = Math.trunc(safeInteger(next) / 4)
    const month = next() % 12 + 1
    const delta = safeInteger(next)
    const exact = BigInt(year) * 12n + BigInt(month - 1) + BigInt(delta)
    if (exact < min || exact > max) {
      assert.throws(() => shiftCalendarMonth(year, month, delta), RangeError)
    } else {
      assert.deepEqual(shiftCalendarMonth(year, month, delta), {
        year: Number(floorDiv(exact, 12n)), month: Number(mod(exact, 12n)) + 1,
      })
    }
  }
})
