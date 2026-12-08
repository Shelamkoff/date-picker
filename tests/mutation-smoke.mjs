// Deliberate, reviewable semantic regressions in a disposable copy of dist.
// This is a targeted mutation gate, not a whole-project mutation score.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'date-picker-mutation-'))
const mutations = [
  ['stale frame clears a newer generation', 'dom/WheelMotion.js', 'token !== this.#animationToken)', 'false)', 'wheel-motion.test.mjs'],
  ['scheduled animation is not cancelled', 'dom/WheelMotion.js', 'cancel?.();', 'void cancel;', 'wheel-motion.test.mjs'],
  ['range budget is off by one', 'core/calendar-selection.js', 'length > this.#options.rangeValidationBudget', 'length >= this.#options.rangeValidationBudget', 'range-budget.test.mjs'],
  ['notification queue discards nested notifications', 'core/notification-queue.js', 'while (this.#head !== null)', 'if (this.#head !== null)', 'notification-queue.test.mjs'],
  ['notification queue breaks FIFO sibling links', 'core/notification-queue.js', 'this.#tail.next = node;', 'this.#head = node;', 'notification-queue.test.mjs'],
  ['wheel ignores default-zone changes', 'core/controller.js', 'zone === this.#timeZone', 'true', 'timezone-cache.test.mjs'],
  ['default-zone cache is bypassed', 'core/time-zone.js', 'setting === cachedSetting && cachedState !== undefined', 'false', 'timezone-performance.test.mjs'],
  ['repeated local minutes lose their second occurrence', 'core/calendar.js', 'offset === primaryOffset', 'true', 'core-audit-fold.test.mjs'],
  ['large ordinals lose exact arithmetic', 'core/calendar-selection.js', 'if (!Number.isSafeInteger(z))', 'if (false)', 'calendar-core-audit-integer.test.mjs'],
]
function run(tests) {
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...tests.map(name => join(scratch, 'tests', name))], {
    cwd: scratch, env: { ...process.env, TZ: 'UTC' }, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error || result.signal) throw new Error('Mutation test process did not complete', { cause: result.error })
  return result
}
try {
  cpSync(join(root, 'dist'), join(scratch, 'dist'), { recursive: true })
  mkdirSync(join(scratch, 'tests'))
  writeFileSync(join(scratch, 'package.json'), '{"type":"module","private":true}')
  const tests = [...new Set(mutations.map(mutation => mutation[4]))]
  for (const name of tests) cpSync(join(root, 'tests', name), join(scratch, 'tests', name))
  const baseline = run(tests)
  assert.equal(baseline.status, 0, 'Unmodified baseline failed: ' + baseline.stdout + baseline.stderr)
  const survivors = []
  for (const [name, file, original, replacement, testFile] of mutations) {
    const path = join(scratch, 'dist', file)
    const contents = readFileSync(path, 'utf8')
    assert.ok(contents.includes(original) && contents.indexOf(original) === contents.lastIndexOf(original), 'Mutation anchor must match once: ' + name)
    try {
      writeFileSync(path, contents.replace(original, replacement))
      const result = run([testFile])
      if (result.status === 0) { survivors.push(name); console.log('SURVIVED:', name) }
      else {
        const output = result.stdout + result.stderr
        assert.ok(/# fail [1-9]\d*/.test(output) && /(?:ERR_ASSERTION|AssertionError)/.test(output),
          'Mutant did not fail through an assertion: ' + name + '\n' + output)
        console.log('KILLED:', name)
      }
    } finally { writeFileSync(path, contents) }
  }
  console.log('Targeted mutation gate:', mutations.length - survivors.length + '/' + mutations.length, 'killed')
  assert.deepEqual(survivors, [], 'Surviving semantic regressions')
} finally { rmSync(scratch, { recursive: true, force: true }) }
