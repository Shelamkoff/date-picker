import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const archiveDir = process.env.RELEASE_PACKAGE_DIR
assert.ok(archiveDir, 'RELEASE_PACKAGE_DIR is required')
const manifest = JSON.parse(await readFile(resolve(archiveDir, 'release.json'), 'utf8'))
assert.equal(manifest.name, '@shelamkoff/date-picker')
assert.equal(manifest.revision, process.env.GITHUB_SHA)
assert.equal(manifest.filename, basename(manifest.filename))
const archive = resolve(archiveDir, manifest.filename)
const bytes = await readFile(archive)
assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.sha256)
assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), manifest.integrity)

const temporary = await mkdtemp(resolve(tmpdir(), 'date-picker-release-runtime-'))
try {
  const consumer = resolve(temporary, 'consumer')
  await mkdir(consumer)
  await writeFile(resolve(consumer, 'package.json'), JSON.stringify({ name: 'date-picker-runtime-consumer', private: true, type: 'module' }))
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(npm, ['install', '--engine-strict', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', archive], { cwd: consumer, stdio: 'inherit' })
  const installed = JSON.parse(await readFile(resolve(consumer, 'node_modules/@shelamkoff/date-picker/package.json'), 'utf8'))
  assert.equal(installed.version, manifest.version)
  assert.deepEqual(installed.dependencies ?? {}, {})
  await copyFile(resolve(root, 'tests/fixtures/consumer-smoke.mjs'), resolve(consumer, 'smoke.mjs'))
  execFileSync(process.execPath, ['smoke.mjs'], { cwd: consumer, stdio: 'inherit' })
  console.log(JSON.stringify({ node: process.version, revision: manifest.revision, version: manifest.version, sha256: manifest.sha256, exactArchive: 'passed' }))
} finally {
  await rm(temporary, { recursive: true, force: true })
}
