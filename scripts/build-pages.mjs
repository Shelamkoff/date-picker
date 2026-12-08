import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const revision = process.env.GITHUB_SHA ?? 'local'
if (revision !== 'local' && !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid Pages revision')
const site = join(root, '_site')
await rm(site, { recursive: true, force: true })
await mkdir(join(site, 'dist', revision), { recursive: true })
await mkdir(join(site, 'demo-assets', revision), { recursive: true })
await cp(join(root, 'dist'), join(site, 'dist', revision), { recursive: true })
await cp(join(root, 'demo-assets'), join(site, 'demo-assets', revision), { recursive: true })
await cp(join(root, 'src/style.css'), join(site, 'style-' + revision + '.css'))
await cp(join(root, 'demo.css'), join(site, 'demo-' + revision + '.css'))
let html = await readFile(join(root, 'index.html'), 'utf8')
for (const [before, after] of [
  ['./src/style.css', './style-' + revision + '.css'],
  ['./demo.css', './demo-' + revision + '.css'],
  ['./demo.js', './demo-' + revision + '.js'],
  ['./demo-assets/', './demo-assets/' + revision + '/'],
]) {
  if (!html.includes(before)) throw new Error('Missing demo asset reference: ' + before)
  html = html.replaceAll(before, after)
}
let script = await readFile(join(root, 'demo.js'), 'utf8')
if (!script.includes('./dist/index.js')) throw new Error('Missing engine import')
script = script.replaceAll('./dist/index.js', './dist/' + revision + '/index.js')
await writeFile(join(site, 'index.html'), html)
await writeFile(join(site, 'demo-' + revision + '.js'), script)
await writeFile(join(site, '.nojekyll'), '')
console.log('Pages artifact assembled: ' + revision)
