import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Public Palm UI source revisions; these are demo-only, never npm dependencies.
const sources = {
  tokens: 'cec025b13bd1e868267120438fcc9e8a80a22f0b',
  styles: 'b6b24507e07c162606d1979ced55af71cc1e6596',
  core: 'a4ccaa190379e9779081b05ddc61b5e10e1f7366',
  select: '1961e522602e9adef0cf3add74ee1136f5023141',
}
const output = join(root, 'demo-assets')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
async function hashes(directory, prefix = directory) {
  const result = {}
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) Object.assign(result, await hashes(path, prefix))
    else if (entry.name !== 'manifest.json') result[relative(prefix, path).replaceAll('\\', '/')] = sha256(await readFile(path))
  }
  return result
}
async function current() {
  try {
    const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'))
    return JSON.stringify(manifest.revisions) === JSON.stringify(sources)
      && JSON.stringify(await hashes(output)) === JSON.stringify(manifest.files)
      && ['palm.css','styles.css','core/index.js','select/index.js','select-styles/index.css'].every(path => manifest.files[path])
  } catch { return false }
}
if (await current()) {
  console.log('Palm UI demo assets already match pinned sources.')
} else {
  const temporary = await mkdtemp(join(tmpdir(), 'date-picker-palm-'))
  try {
    for (const [name, revision] of Object.entries(sources)) {
      const checkout = join(temporary, name)
      await mkdir(checkout)
      const git = (...args) => execFileSync('git', args, { cwd: checkout, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' })
      git('init', '--quiet')
      git('fetch', '--depth=1', 'https://github.com/palmui/' + name + '.git', revision)
      git('checkout', '--quiet', '--detach', 'FETCH_HEAD')
      if (git('rev-parse', 'HEAD').trim() !== revision) throw new Error('Palm UI revision mismatch: ' + name)
    }
    const run = (name, script, ...args) => execFileSync(process.execPath, [script, ...args], { cwd: join(temporary, name), stdio: 'inherit' })
    run('tokens', 'scripts/build-tokens.mjs')
    run('styles', 'scripts/build.mjs')
    const compiler = join(root, 'node_modules/typescript/bin/tsc')
    run('core', compiler, '-p', 'tsconfig.json')
    const selectModules = join(temporary, 'select', 'node_modules', '@palmui')
    await mkdir(selectModules, { recursive: true })
    await symlink(join(temporary, 'core'), join(selectModules, 'core'), 'junction')
    run('select', compiler, '-p', 'tsconfig.json')
    const stage = join(temporary, 'assets')
    await mkdir(stage)
    await cp(join(temporary, 'tokens', 'dist', 'palm.css'), join(stage, 'palm.css'))
    await cp(join(temporary, 'styles', 'dist', 'index.css'), join(stage, 'styles.css'))
    await cp(join(temporary, 'core', 'dist'), join(stage, 'core'), { recursive: true })
    await cp(join(temporary, 'select', 'dist'), join(stage, 'select'), { recursive: true })
    await cp(join(temporary, 'select', 'styles'), join(stage, 'select-styles'), { recursive: true })
    await writeFile(join(stage, 'manifest.json'), JSON.stringify({ revisions: sources, files: await hashes(stage) }, null, 2) + '\n')
    await rm(output, { recursive: true, force: true })
    await cp(stage, output, { recursive: true })
    console.log('Prepared Palm UI tokens, styles, core and native Select from immutable public revisions.')
  } finally { await rm(temporary, { recursive: true, force: true }) }
}
