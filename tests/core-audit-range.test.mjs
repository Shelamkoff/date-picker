import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { integerRange } from '../dist/core/index.js'

test('integerRange stops when adding the step cannot advance a finite number', () => {
  // Isolate a potentially non-terminating public helper from the test runner.
  // A memory limit also bounds the pre-fix failure without changing the API.
  const moduleUrl = new URL('../dist/core/index.js', import.meta.url).href
  const result = spawnSync(process.execPath, [
    '--max-old-space-size=32',
    '--input-type=module',
    '-e',
    `
      import { integerRange } from ${JSON.stringify(moduleUrl)};
      console.log(JSON.stringify([
        integerRange(2 ** 53, 2 ** 53),
        integerRange(-(2 ** 53 + 4), -(2 ** 53 + 4)),
        integerRange(Number.MAX_VALUE, Number.MAX_VALUE),
        integerRange(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1),
      ]));
    `,
  ], { encoding: 'utf8', timeout: 2000 })

  assert.equal(result.status, 0, `range generation failed: ${result.error?.message ?? result.signal}`)
  assert.deepEqual(JSON.parse(result.stdout), [
    [2 ** 53],
    [-(2 ** 53 + 4)],
    [Number.MAX_VALUE],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1],
  ])
})

test('integerRange preserves progressing large steps and ordinary integer coercion', () => {
  assert.deepEqual(integerRange(2 ** 53, 2 ** 53 + 4, 2), [2 ** 53, 2 ** 53 + 2, 2 ** 53 + 4])
  assert.deepEqual(integerRange(-2.8, 3.8, 2.8), [-2, 0, 2])
  assert.deepEqual(integerRange(3, 2), [])
  assert.deepEqual(integerRange(1, 2, Number.NaN), [])
})


test('integerRange rejects unbounded allocation before materializing large integer ranges', () => {
  assert.throws(() => integerRange(0, 1_000_000), /one million/)
  assert.throws(() => integerRange(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), RangeError)
  assert.deepEqual(integerRange(0, 4_000_000, 2_000_000), [0, 2_000_000, 4_000_000])
})
