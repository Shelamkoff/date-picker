import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit } from '@playwright/test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
}

/** Each suite owns its server and browser, including failed launches. */
export async function launchTestBrowser({ rootDirectory } = {}) {
  const siteRoot = rootDirectory ? resolve(root, rootDirectory) : root
  const name = process.env.BROWSER ?? 'chromium'
  const browserType = { chromium, firefox, webkit }[name]
  if (!browserType) throw new Error(`Unsupported browser: ${name}`)

  let server
  let url = process.env.AUDIT_URL
  if (!url) {
    server = createServer(async (request, response) => {
      try {
        const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
        const path = resolve(siteRoot, `.${pathname === '/' ? '/index.html' : pathname}`)
        if (!path.startsWith(`${siteRoot}${sep}`)) {
          response.writeHead(403).end()
          return
        }
        const body = await readFile(path)
        response.writeHead(200, { 'Content-Type': contentTypes[extname(path)] ?? 'application/octet-stream' })
        response.end(body)
      } catch {
        response.writeHead(404).end()
      }
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    server.unref()
    url = `http://127.0.0.1:${server.address().port}/index.html`
  }

  try {
    const options = {}
    if (process.env.BROWSER_EXECUTABLE) options.executablePath = process.env.BROWSER_EXECUTABLE
    if (process.env.BROWSER_ARGS) options.args = JSON.parse(process.env.BROWSER_ARGS)
    const browser = await browserType.launch(options)
    browser.once('disconnected', () => server?.close())
    console.log(`Browser: ${name} ${browser.version()}`)
    return { browser, url }
  } catch (error) {
    server?.close()
    throw error
  }
}

/** Firefox preserves attr() in computed content. Other engines quote the resolved label. */
export function installWeekdayReader() {
  window.readCompactWeekday = header => {
    const content = getComputedStyle(header, '::after').content
    if (content === 'none' || content === 'normal') return null
    if (content === 'attr(data-compact)') return header.getAttribute('data-compact')
    return JSON.parse(content)
  }
}

/** Choose through the real Palm UI combobox, never its hidden form control. */
export async function chooseDemoOption(page, id, label) {
  const host = page.locator('#' + id)
  const trigger = host.getByRole('combobox')
  await trigger.click()
  await host.getByRole('option', { name: label, exact: true }).click()
}
