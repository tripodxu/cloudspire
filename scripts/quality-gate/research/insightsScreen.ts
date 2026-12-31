import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { handleApiRequest } from '../../../src/server/router.js'
import { distribution } from './meter.js'

const desktop = resolve(import.meta.dir, '../../../desktop')
const limitMs = 500

// Never put renderer text, URLs, exception messages, or the local token into evidence.
const driverFailure = z.object({
  step: z.enum([
    'bootstrap', 'indicator', 'reading', 'open-insights', 'window', 'requests', 'list', 'chart', 'point',
    'select-point', 'change', 'select-change', 'page-size', 'keyboard', 'load-more', 'close', 'closed',
  ]),
  round: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  reason: z.enum(['control-timeout', 'renderer-error']),
  dialog: z.boolean(),
  panel: z.boolean(),
  composition: z.boolean(),
  remaining: z.boolean(),
  retry: z.boolean(),
  visible: z.boolean(),
  mounted: z.boolean(),
  trigger: z.enum(['missing', 'hidden', 'disabled', 'ready']),
  exception: z.enum(['none', 'update-depth', 'render-loop', 'dom-error', 'type-error', 'script-error']),
}).strict()

export function screenResult(body: unknown, expected: number) {
  if (Array.isArray(body) && body.length === expected &&
      body.every(value => Number.isFinite(value) && value >= 0 && value < 60_000)) {
    return { values: body as number[] }
  }
  const failure = driverFailure.safeParse(body)
  if (failure.success && failure.data.round <= expected && failure.data.completed <= failure.data.round) {
    return { values: [], failure: failure.data }
  }
  return { values: [], failure: { reason: 'invalid-renderer-report' } }
}

// Measure in the renderer, from the real entry button to the first painted,
// usable window panel. Neither process startup nor the test RPC is timed.
function driver(id: string, base: string, token: string, rounds: number) {
  return `
    const endpoint = ${JSON.stringify(base)}
    const token = ${JSON.stringify(token)}
    const sessionId = ${JSON.stringify(id)}
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    let step = 'bootstrap'
    let round = 0
    let exception = 'none'
    function recordError(error) {
      if (exception !== 'none') return
      const message = String(error?.message ?? '')
      exception = message.includes('Maximum update depth') ? 'update-depth'
        : message.includes('Too many re-renders') ? 'render-loop'
        : error instanceof DOMException ? 'dom-error'
        : error instanceof TypeError ? 'type-error' : 'script-error'
    }
    window.addEventListener('error', event => recordError(event.error))
    window.addEventListener('unhandledrejection', event => recordError(event.reason))
    const trigger = () => document.querySelector('button[data-testid="context-usage-indicator"][aria-expanded="false"]:not([hidden])')
    const reading = () => {
      const button = trigger()
      return button?.getAttribute('aria-label')?.endsWith('%') && button
    }
    const timeout = Error('No interactive control')
    async function ready(name, find) {
      step = name
      const deadline = performance.now() + 20000
      while (performance.now() < deadline) {
        const element = find()
        if (element && element.getClientRects().length && !element.disabled) return element
        await frame()
      }
      throw timeout
    }
    let results = []
    try {
      await import('/src/theme/globals.css')
      const { createElement } = await import('react')
      const { createRoot } = await import('react-dom/client')
      const { setAuthToken, setBaseUrl } = await import('/src/api/client.ts')
      setBaseUrl(endpoint)
      setAuthToken(token)
      const { useSettingsStore } = await import('/src/stores/settingsStore.ts')
      useSettingsStore.setState({ locale: 'en' })
      const { ContextUsageIndicator } = await import('/src/components/chat/ContextUsageIndicator.tsx')
      createRoot(document.getElementById('root')).render(
        createElement(ContextUsageIndicator, { sessionId, messageCount: 200, chatState: 'idle' })
      )
      // This fixture replaces main.tsx. Acknowledge the same index.html
      // startup watchdog after mount or it replaces the root after 8 seconds.
      await ready('indicator', trigger)
      window.__CLOUDSPIRE_BOOTSTRAPPED__ = true
      for (let i = 0; i < ${rounds}; i++) {
        round = i + 1
        // The loading button appears before the first inspection and the
        // effect that resets popovers on mount. Click only a measured ring.
        const indicator = await ready('reading', reading)
        indicator.click()
        const button = await ready('open-insights', () => Array.from(document.querySelectorAll('button')).find(
          node => node.textContent.trim() === 'Context insights'
        ))
        const start = performance.now()
        button.click()
        await ready('window', () => {
          const view = document.querySelector('[role="dialog"] [role="tabpanel"]')
          return view?.innerText.includes('Window composition') && view.innerText.includes('tokens remaining') &&
            document.querySelector('[role="dialog"] [role="tab"]')
        })
        await frame()
        results.push(performance.now() - start)
        if (i === ${rounds - 1}) {
          const tab = await ready('requests', () => Array.from(document.querySelectorAll('[role="tab"]')).find(
            node => node.textContent.trim() === 'Requests'
          ))
          tab.click()
          const list = await ready('list', () => document.querySelector('[role="listbox"][aria-label="Requests"]'))
          const chart = await ready('chart', () => document.querySelector('[role="group"][aria-label="Input by request"]'))
          const point = await ready('point', () => chart.querySelector('button[aria-pressed="false"]'))
          point.click()
          await ready('select-point', () => point.getAttribute('aria-pressed') === 'true' && point)
          const change = await ready('change', () => Array.from(document.querySelectorAll('[role="radio"]')).find(
            node => node.textContent.trim() === 'Change'
          ))
          change.click()
          await ready('select-change', () => change.getAttribute('aria-checked') === 'true' && change)
          const move = async (key, size, position) => {
            await ready('page-size', () => list.querySelector('[aria-setsize="' + size + '"]'))
            list.focus()
            list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
            await ready('keyboard', () => list.querySelector('[aria-posinset="' + position + '"][aria-selected="true"]'))
          }
          await move('End', 100, 100)
          const more = await ready('load-more', () => Array.from(document.querySelectorAll('button')).find(
            node => node.textContent.trim() === 'Load earlier records'
          ))
          more.click()
          await move('End', 200, 200)
          await move('Home', 200, 1)
        }
        const close = await ready('close', () => document.querySelector('[role="dialog"] button[aria-label="Close dialog"]'))
        close.click()
        // The renderer may replace a trigger while dismissing a portal. Check
        // the current, interactive control, never the detached opening node.
        await ready('closed', () => !document.querySelector('[role="dialog"]') && reading())
        if (exception !== 'none') throw Error('Renderer failed')
      }
    } catch (error) {
      const dialog = document.querySelector('[role="dialog"]')
      const panel = dialog?.querySelector('[role="tabpanel"]')
      const current = document.querySelector('[data-testid="context-usage-indicator"]')
      if (error !== timeout) recordError(error)
      results = {
        step, round, completed: results.length, reason: error === timeout ? 'control-timeout' : 'renderer-error',
        dialog: !!dialog, panel: !!panel, composition: !!panel?.innerText.includes('Window composition'),
        remaining: !!panel?.innerText.includes('tokens remaining'),
        retry: !!dialog?.innerText.includes('Retry'), visible: document.visibilityState === 'visible',
        mounted: !!document.getElementById('root')?.firstElementChild, exception,
        trigger: !current ? 'missing' : current.hidden || !current.getClientRects().length ? 'hidden'
          : current.disabled ? 'disabled' : 'ready',
      }
    }
    await fetch(endpoint + '/done', {
      method: 'POST', body: JSON.stringify(results),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    })
  `
}

export function checkDriverSyntax() {
  new Bun.Transpiler({ loader: 'js' }).transformSync(driver('fixture', 'http://127.0.0.1:1', 'fixture', 1))
}

export async function measureScreen(
  home: string, id: string, warmup: number, repetitions: number, route: typeof handleApiRequest,
) {
  const { installedBrowser } = await import('./desktop.js')
  const chrome = installedBrowser()
  if (!chrome || !Bun.which('node') || !existsSync(join(desktop, 'node_modules/vite/package.json'))) {
    return { status: 'blocked', reason: 'local-browser-or-vite-unavailable', limitMs }
  }
  const { getPort, cleanupBrowserProfileProcesses, stopDesktopSmokeProcess, waitForHttp } =
    await import('../desktop-smoke/execute.js')
  const { shell, viteSource } = await import('./desktopShell.js')
  const token = process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN!
  const done = Promise.withResolvers<ReturnType<typeof screenResult>>()
  const expected = warmup + repetitions + 1
  const page = '/insights-' + crypto.randomUUID() + '.html'
  const profile = join(home, 'insights-profile')
  const log = join(home, 'cleanup.log')
  const html = join(home, 'insights.html')
  const previous = process.env.CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN
  let origin = ''
  let eventPages = 0
  let reads = 0
  let denied = 0
  const routeErrors: Record<string, number> = {}
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const reject = () => { denied++; return new Response(null, { status: 403 }) }
      if (!origin || request.headers.get('origin') !== origin) return reject()
      const headers = {
        'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Cache-Control': 'no-store',
      }
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
      if (request.headers.get('authorization') !== 'Bearer ' + token) return reject()
      const url = new URL(request.url)
      if (request.method === 'POST' && url.pathname === '/done') {
        done.resolve(screenResult(await request.json().catch(() => null), expected))
        return new Response(null, { status: 204, headers })
      }
      const events = '/api/research/insights/' + id + '/events'
      const allowed = ['/api/sessions/' + id + '/inspection', '/api/research/selection/' + id, events]
      if (request.method !== 'GET' || !allowed.includes(url.pathname)) return reject()
      const result = await route(request, url, { requestKind: 'local-trusted', localRenderer: true })
      if (!result.ok) {
        const name = url.pathname === events ? 'events' : url.pathname.includes('/selection/') ? 'selection' : 'inspection'
        const key = name + '-' + result.status
        routeErrors[key] = (routeErrors[key] ?? 0) + 1
      }
      if (url.pathname.includes('/selection/') && result.ok) reads++
      if (url.pathname === events && result.ok) eventPages++
      return new Response(result.body, {
        status: result.status, headers: { ...headers, 'Content-Type': 'application/json' },
      })
    },
  })
  const base = 'http://127.0.0.1:' + server.port
  const children: Bun.Subprocess[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let stage = 'start'
  try {
    const port = await getPort()
    origin = 'http://127.0.0.1:' + port
    process.env.CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN = origin
    await mkdir(profile)
    const pageSource = shell(await readFile(join(desktop, 'index.html'), 'utf8'), id, base, token)
    const entry = "await import('/src/main.tsx')"
    if (pageSource.split(entry).length !== 2) throw Error('Missing desktop entry')
    await writeFile(html, pageSource.replace(entry, () => driver(id, base, token, expected)))
    stage = 'vite'
    const vite = Bun.spawn(['node', '--input-type=module', '-e', viteSource], {
      cwd: desktop, env: { ...process.env, VITE_DESKTOP_SERVER_URL: base, SMOKE_HTML: html,
        SMOKE_CACHE: join(home, 'vite-cache'), SMOKE_PAGE: page, SMOKE_PORT: String(port) },
      stdout: 'ignore', stderr: 'ignore',
    })
    children.push(vite)
    const stopped = (child: Bun.Subprocess) => child.exited.then(() => { throw Error('Exited early') })
    await Promise.race([waitForHttp(origin + page, 25_000), stopped(vite)])
    stage = 'browser'
    const browser = Bun.spawn([chrome, '--headless=new', '--user-data-dir=' + profile, '--disable-extensions',
      '--disable-notifications', '--disable-background-networking', '--disable-sync', '--no-first-run',
      '--no-default-browser-check', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=localhost;127.0.0.1',
      '--window-size=1200,820', origin + page], { cwd: home, stdout: 'ignore', stderr: 'ignore' })
    children.push(browser)
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Timeout')), 180_000) })
    const { values: all, failure } = await Promise.race([done.promise, stopped(vite), stopped(browser), timeout])
    if (failure || all.length !== expected || reads !== expected || eventPages !== 2 || denied) {
      return { status: 'failed', stage, limitMs, reads, eventPages, denied, expected, routeErrors,
        failure: failure ?? { reason: 'incomplete-workload', completed: all.length } }
    }
    const values = all.slice(1 + warmup)
    const hot = distribution(values)
    return { status: hot.p95 <= limitMs ? 'passed' : 'failed', limitMs, cold: all[0], hot, values, reads, eventPages, denied }
  } catch (error) {
    const reason = error instanceof Error && error.message === 'Timeout' ? 'browser-timeout'
      : error instanceof Error && error.message === 'Exited early' ? 'process-exited' : 'setup-error'
    return { status: 'failed', stage, limitMs, reads, eventPages, denied, expected, routeErrors, failure: { reason } }
  } finally {
    clearTimeout(timer)
    server.stop(true)
    if (previous === undefined) delete process.env.CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN
    else process.env.CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN = previous
    for (const child of children.reverse()) {
      if (child.exitCode === null) await stopDesktopSmokeProcess(child, 'insights', log)
    }
    cleanupBrowserProfileProcesses(profile, log)
  }
}
