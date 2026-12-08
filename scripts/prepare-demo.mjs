import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Public Palm UI source revisions; these are demo-only, never npm dependencies.
const sources = {
  tokens: { revision: 'cec025b13bd1e868267120438fcc9e8a80a22f0b', build: 'scripts/build-tokens.mjs', css: 'dist/palm.css', target: 'palm.css' },
  styles: { revision: 'b6b24507e07c162606d1979ced55af71cc1e6596', build: 'scripts/build.mjs', css: 'dist/index.css', target: 'styles.css' },
}
const output = join(root, 'demo-assets')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const pins = Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, source.revision]))
async function current() {
  try {
    const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'))
    if (JSON.stringify(manifest.revisions) !== JSON.stringify(pins)) return false
    for (const { target } of Object.values(sources)) {
      if (sha256(await readFile(join(output, target))) !== manifest.files[target]) return false
    }
    return true
  } catch { return false }
}
if (await current()) {
  console.log('Palm UI demo styles already match pinned sources.')
} else {
  const temporary = await mkdtemp(join(tmpdir(), 'date-picker-palm-'))
  try {
    const files = {}
    for (const [name, source] of Object.entries(sources)) {
      const checkout = join(temporary, name)
      await mkdir(checkout)
      const git = (...args) => execFileSync('git', args, { cwd: checkout, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' })
      git('init', '--quiet')
      git('fetch', '--depth=1', 'https://github.com/palmui/' + name + '.git', source.revision)
      git('checkout', '--quiet', '--detach', 'FETCH_HEAD')
      if (git('rev-parse', 'HEAD').trim() !== source.revision) throw new Error('Palm UI revision mismatch: ' + name)
      execFileSync(process.execPath, [source.build], { cwd: checkout, stdio: 'inherit' })
      files[source.target] = sha256(await readFile(join(checkout, source.css)))
    }
    await mkdir(output, { recursive: true })
    for (const [name, source] of Object.entries(sources)) {
      await copyFile(join(temporary, name, source.css), join(output, source.target))
    }
    await writeFile(join(output, 'manifest.json'), JSON.stringify({ revisions: pins, files }, null, 2) + '\n')
    console.log('Prepared Palm UI demo styles from immutable public revisions.')
  } finally { await rm(temporary, { recursive: true, force: true }) }
}
