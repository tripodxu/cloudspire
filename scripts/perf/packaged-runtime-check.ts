/**
 * Packaged Electron runtime verifier & benchmark harness (W1 / S2 / S3-UI).
 *
 * Runs against a REAL packaged `cloudspire.exe` (baseline or candidate) inside
 * an isolated sandbox (`--user-data-dir`, redirected HOME/APPDATA/CLAUDE_CONFIG_DIR)
 * with external Windows Private Working Set sampling and zero real user-state writes.
 *
 * Modes:
 *   --mode w1-offline    Verify sharp, node-pty/ConPTY, rg.exe, Mermaid, Shiki/Prism, KaTeX, locale chunking offline
 *   --mode s2-multi-tab  Measure 1/5/10 tabs × 1,000 msgs + Q&A + idle + switch back + close
 *   --mode s3-history-ui Measure 10k & 100k UI first-operable latency, page up, search & jump
 */
import { measureBuild } from './packaged-build'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { WebSocket } from 'ws'
import { createQualityGateSandbox } from '../quality-gate/sandbox.js'
import { sanitizePath } from '../../src/utils/sessionStoragePortable.js'
import { seedDesktopUiSmokeProvider } from '../quality-gate/desktop-smoke/deterministic.js'
import { median, startProcessTreeSampler, summarizeTreeSamples, type TreeSample, type TreeSummary } from './process-tree-sampler.js'
import { terminateAppProcessTree, type TerminateTreeResult } from './windows-process-control.js'
import { generateHistoryFixture } from './history-fixture.js'

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAGklEQVR4nGP4z8DAwMDAxIAKGBgY/zPQAADGAgL9jQ4ykgAAAABJRU5ErkJggg=='

type Mode = 'w1-offline' | 's2-multi-tab' | 's3-history-ui'
type Assertion = { name: string; ok: boolean; detail?: unknown }

function parseArgs(argv: string[]) {
  const get = (flag: string) => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const mode = get('--mode') as Mode
  if (!['w1-offline', 's2-multi-tab', 's3-history-ui'].includes(mode)) {
    throw new Error('--mode must be w1-offline, s2-multi-tab, or s3-history-ui')
  }
  const appExe = resolve(get('--app-exe') ?? 'desktop/build-artifacts/electron/win-unpacked/cloudspire.exe')
  if (!existsSync(appExe)) throw new Error(`app executable not found: ${appExe}`)
  const out = resolve(get('--out') ?? `artifacts/perf/packaged-${mode}`)
  const label = get('--label') ?? 'candidate'
  const idleSeconds = Number(get('--idle-seconds') ?? '600')
  const fixture10k = resolve(get('--fixture-10k') ?? 'artifacts/perf/fixtures/history-10000.jsonl')
  const fixture100k = resolve(get('--fixture-100k') ?? 'artifacts/perf/fixtures/history-100000.jsonl')
  const build = measureBuild(appExe, get('--commit') ?? '', get('--installer'))
  return { mode, build, appExe, out, label, idleSeconds, fixture10k, fixture100k }
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      server.close(() => resolvePort(typeof addr === 'object' && addr ? addr.port : 0))
    })
  })
}

type CdpClient = {
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
  evaluate<T = unknown>(expression: string): Promise<T>
  close(): void
  consoleErrors: string[]
  pageErrors: string[]
  failedRequests: Array<{ url: string; errorText: string }>
}

async function connectCdp(debugPort: number, timeoutMs = 90_000): Promise<CdpClient> {
  const deadline = Date.now() + timeoutMs
  let target: { id: string; webSocketDebuggerUrl?: string; type?: string } | undefined
  while (Date.now() < deadline) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1500) })).json()) as Array<{
        id: string
        type?: string
        webSocketDebuggerUrl?: string
      }>
      target = list.find(item => item.type === 'page' && item.webSocketDebuggerUrl)
      if (target) break
    } catch { /* booting */ }
    await Bun.sleep(150)
  }
  if (!target?.webSocketDebuggerUrl) throw new Error('CDP page target did not appear')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej) })
  let nextId = 1
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>()
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const failedRequests: Array<{ url: string; errorText: string }> = []
  const urlsByRequestId = new Map<string, string>()

  ws.on('message', raw => {
    const msg = JSON.parse(String(raw)) as {
      id?: number
      method?: string
      params?: Record<string, unknown>
      result?: Record<string, unknown>
      error?: { message?: string }
    }
    if (msg.id !== undefined) {
      const w = pending.get(msg.id)
      if (!w) return
      pending.delete(msg.id)
      if (msg.error) w.reject(new Error(msg.error.message ?? 'CDP error'))
      else w.resolve(msg.result ?? {})
      return
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const args = (msg.params.args as Array<{ value?: unknown; description?: string }> | undefined) ?? []
      consoleErrors.push(args.map(a => a.description ?? String(a.value ?? '')).join(' '))
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const ex = msg.params?.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined
      pageErrors.push(ex?.exception?.description ?? ex?.text ?? 'exceptionThrown')
    } else if (msg.method === 'Network.requestWillBeSent') {
      const id = String(msg.params?.requestId ?? '')
      const url = String((msg.params?.request as { url?: string } | undefined)?.url ?? '')
      if (id && url) urlsByRequestId.set(id, url)
    } else if (msg.method === 'Network.loadingFailed') {
      const id = String(msg.params?.requestId ?? '')
      const url = urlsByRequestId.get(id) ?? id
      const errorText = String(msg.params?.errorText ?? 'failed')
      if (!Boolean(msg.params?.canceled)) failedRequests.push({ url, errorText })
    }
  })

  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolveSend, rejectSend) => {
      const id = nextId++
      pending.set(id, { resolve: resolveSend, reject: rejectSend })
      ws.send(JSON.stringify({ id, method, params }))
    })

  await send('Runtime.enable')
  await send('Network.enable')
  await send('Page.enable')

  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) throw new Error(`CDP evaluate failed: ${JSON.stringify(res.exceptionDetails)}`)
    return (res.result as { value?: T } | undefined)?.value as T
  }

  return {
    send,
    evaluate,
    close: () => { try { ws.close() } catch { /* ignore */ } },
    consoleErrors,
    pageErrors,
    failedRequests,
  }
}

async function waitForFn<T>(cdp: CdpClient, expr: string, timeoutMs = 60_000, pollMs = 150): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: unknown
  while (Date.now() < deadline) {
    try {
      const val = await cdp.evaluate<T>(expr)
      if (val) return val
      last = val
    } catch (error) {
      last = String(error)
    }
    await Bun.sleep(pollMs)
  }
  throw new Error(`waitForFn timed out (${timeoutMs}ms): ${expr.slice(0, 120)}; last=${JSON.stringify(last)}`)
}

async function launchPackagedApp(options: {
  appExe: string
  sandbox: ReturnType<typeof createQualityGateSandbox>
  extraEnv?: Record<string, string>
  maxSamplerMs?: number
}) {
  const userDataDir = join(options.sandbox.home, 'userData')
  mkdirSync(userDataDir, { recursive: true })
  const debugPort = await freePort()
  const appEnv: NodeJS.ProcessEnv = {
    ...options.sandbox.env,
    ELECTRON_ENABLE_LOGGING: '0',
    CLOUDSPIRE_DISABLE_UPDATE_CHECK: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
    CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1',
    ...options.extraEnv,
  }
  const child = spawn(
    options.appExe,
    [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${userDataDir}`, '--no-sandbox'],
    { cwd: options.sandbox.home, env: appEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const sampler = startProcessTreeSampler({
    rootPid: child.pid!,
    intervalMs: 1000,
    fastIntervalMs: 250,
    fastForMs: 5000,
    maxDurationMs: options.maxSamplerMs ?? 600_000,
  })
  const cdp = await connectCdp(debugPort, 90_000)

  // Wait for sidecar port & health
  let serverPort: number | null = null
  const portDeadline = Date.now() + 60_000
  while (!serverPort && Date.now() < portDeadline) {
    for (const snap of sampler.rawSnapshots()) {
      for (const proc of snap.processes) {
        if (proc.cmd && /claude-sidecar/i.test(proc.cmd) && /\bserver\b/i.test(proc.cmd)) {
          const m = proc.cmd.match(/--port\s+(\d+)/)
          if (m) serverPort = Number(m[1])
        }
      }
    }
    if (!serverPort) await Bun.sleep(150)
  }
  if (!serverPort) throw new Error('Sidecar server port not detected')
  const base = `http://127.0.0.1:${serverPort}`
  const healthDeadline = Date.now() + 60_000
  while (Date.now() < healthDeadline) {
    try {
      if ((await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })).ok) break
    } catch { /* booting */ }
    await Bun.sleep(150)
  }
  // Wait for desktop composer to render
  await waitForFn(cdp, `Boolean(document.querySelector('[data-composer-editor], textarea'))`, 60_000)

  const cleanup = async (): Promise<{ samples: TreeSample[]; issues: string[]; exitInfo: TerminateTreeResult }> => {
    const samples = await sampler.stop()
    const exitInfo = await terminateAppProcessTree({
      child,
      gracefulClose: async () => {
        try { await cdp.send('Browser.close') } catch { /* ignore */ }
        cdp.close()
      },
      exePath: options.appExe,
      userDataDir,
    })
    cdp.close()
    return { samples, issues: sampler.measurementIssues(), exitInfo }
  }

  return { child, cdp, sampler, base, serverPort, userDataDir, cleanup }
}

// ---------------------------------------------------------------------------
// Mode 1: W1 Offline Runtime Feature Check
// ---------------------------------------------------------------------------

async function runW1Offline(opts: ReturnType<typeof parseArgs>) {
  const assertions: Assertion[] = []
  const sandbox = createQualityGateSandbox({ label: 'w1-offline', seedProviders: false })
  seedDesktopUiSmokeProvider(sandbox.configDir)
  const workDir = join(sandbox.home, 'workspace')
  mkdirSync(workDir, { recursive: true })
  writeFileSync(join(workDir, 'needle.ts'), 'export const W1_OFFLINE_RIPGREP_NEEDLE = "packaged-rg-ok"\n')

  const sessionId = '11111111-1111-4111-8111-111111111111'
  const projectDir = join(sandbox.configDir, 'projects', sanitizePath(workDir))
  mkdirSync(projectDir, { recursive: true })
  const richContent = [
    'Here is inline math $E = mc^2$ and display math:',
    '',
    '$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$',
    '',
    '```ts',
    'export function greet(name: string): string { return `hello ${name}` }',
    '```',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[Packaged App] --> B[Lazy Mermaid OK]',
    '```',
  ].join('\n')
  const jsonlLines = [
    { type: 'session-meta', workDir, customTitle: 'W1 Offline Feature Check' },
    { type: 'user', uuid: 'w1-u-1', timestamp: '2026-01-01T00:00:00.000Z', cwd: workDir, sessionId, message: { role: 'user', content: 'Render rich content and tool image' } },
    {
      type: 'assistant',
      uuid: 'w1-a-tool',
      timestamp: '2026-01-01T00:00:01.000Z',
      cwd: workDir,
      sessionId,
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1-img-tool', name: 'Bash', input: { command: 'capture' } }] },
    },
    {
      type: 'user',
      uuid: 'w1-u-tool-res',
      timestamp: '2026-01-01T00:00:02.000Z',
      cwd: workDir,
      sessionId,
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'w1-img-tool',
          content: [
            { type: 'text', text: 'image captured' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: TINY_PNG_BASE64 } },
          ],
        }],
      },
    },
    {
      type: 'assistant',
      uuid: 'w1-a-rich',
      timestamp: '2026-01-01T00:00:03.000Z',
      cwd: workDir,
      sessionId,
      message: { role: 'assistant', content: [{ type: 'text', text: richContent }] },
    },
  ]
  writeFileSync(join(projectDir, `${sessionId}.jsonl`), jsonlLines.map(l => JSON.stringify(l)).join('\n') + '\n')

  // 1. Verify packaged node-pty / ConPTY via packaged Electron binary in Node mode
  const appDir = dirname(opts.appExe)
  const unpackedPty = join(appDir, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty')
  const ptyProbe = spawnSync(
    opts.appExe,
    [
      '-e',
      `const pty = require(${JSON.stringify(unpackedPty)}); const p = pty.spawn('cmd.exe', ['/c', 'echo', 'W1_CONPTY_OK'], { cols: 80, rows: 24, cwd: process.cwd() }); let out = ''; p.onData(d => { out += d; }); p.onExit(({ exitCode }) => { console.log(JSON.stringify({ exitCode, ok: out.includes('W1_CONPTY_OK'), sample: out.slice(0, 120) })); process.exit(out.includes('W1_CONPTY_OK') ? 0 : 1); }); setTimeout(() => process.exit(2), 15000);`,
    ],
    {
      cwd: workDir,
      env: { ...sandbox.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 20_000,
    },
  )
  assertions.push({
    name: 'node-pty-conpty-runtime',
    ok: ptyProbe.status === 0 && ptyProbe.stdout.includes('W1_CONPTY_OK'),
    detail: { status: ptyProbe.status, stdout: ptyProbe.stdout.trim(), stderr: ptyProbe.stderr.trim().slice(0, 500) },
  })

  // 2. Launch packaged cloudspire.exe and test sharp, rg.exe, Mermaid, KaTeX, CodeViewer, and lazy locale switch
  const app = await launchPackagedApp({ appExe: opts.appExe, sandbox })
  let samplerStats: { samples: unknown[]; issues: string[]; exitInfo?: TerminateTreeResult } = { samples: [], issues: [] }
  try {
    // 2a. sharp thumbnail processing via /api/sessions/:id/tool-images/...?variant=thumb
    const thumbRes = await fetch(`${app.base}/api/sessions/${sessionId}/tool-images/w1-img-tool/0?variant=thumb`)
    const thumbBytes = Buffer.from(await thumbRes.arrayBuffer())
    assertions.push({
      name: 'sharp-image-thumbnail-runtime',
      ok: thumbRes.status === 200 && thumbBytes.length > 0 && (thumbRes.headers.get('content-type') ?? '').startsWith('image/'),
      detail: { status: thumbRes.status, contentType: thumbRes.headers.get('content-type'), bytes: thumbBytes.length },
    })

    // 2b. bundled ripgrep (rg.exe) local search
    const searchRes = await fetch(`${app.base}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'W1_OFFLINE_RIPGREP_NEEDLE', cwd: workDir }),
    })
    const searchJson = (await searchRes.json()) as { results?: Array<{ file?: string; text?: string }>; total?: number }
    assertions.push({
      name: 'ripgrep-local-search-runtime',
      ok: searchRes.status === 200 && (searchJson.results?.length ?? 0) > 0 && JSON.stringify(searchJson).includes('packaged-rg-ok'),
      detail: { status: searchRes.status, total: searchJson.total, first: searchJson.results?.[0] ?? null },
    })

    // 2c. Open seeded session in packaged renderer and verify lazy Mermaid + lazy KaTeX + CodeViewer
    await app.cdp.evaluate(`
      localStorage.setItem('cloudspire-locale', 'en');
      localStorage.setItem('cloudspire-open-tabs', ${JSON.stringify(JSON.stringify({
        openTabs: [{ sessionId, title: 'W1 Offline Feature Check', type: 'session' }],
        activeTabId: sessionId,
      }))});
      location.reload();
    `)
    await waitForFn(app.cdp, `document.body.innerText.includes('greet')`, 60_000)

    const mermaidRendered = await waitForFn<{ ok: boolean; width: number; height: number }>(
      app.cdp,
      `(() => {
        const svg = document.querySelector('[data-testid="mermaid-diagram-surface"] svg');
        if (!svg) return false;
        const rect = svg.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? { ok: true, width: rect.width, height: rect.height } : false;
      })()`,
      30_000,
    )
    assertions.push({ name: 'mermaid-lazy-render-offline', ok: Boolean(mermaidRendered?.ok), detail: mermaidRendered })

    const katexRendered = await waitForFn<{ count: number; errors: number }>(
      app.cdp,
      `(() => {
        const nodes = document.querySelectorAll('.katex');
        const errors = document.querySelectorAll('.katex-error');
        return nodes.length >= 2 ? { count: nodes.length, errors: errors.length } : false;
      })()`,
      30_000,
    )
    assertions.push({ name: 'katex-lazy-render-offline', ok: katexRendered.count >= 2 && katexRendered.errors === 0, detail: katexRendered })

    const codeRendered = await waitForFn<{
      hasCode: boolean
      engine: string | null
      shikiSpans: number
      prismTokens: number
    }>(
      app.cdp,
      `(() => {
        const container = document.querySelector('[data-code-viewer-content]');
        if (!container) return false;
        const engine = container.getAttribute('data-highlight-engine');
        const shikiSpans = document.querySelectorAll('[data-highlight-engine="shiki"] [data-testid="shiki-container"] code span[style*="color"], [data-highlight-engine="shiki"] code span[style*="color"]').length;
        const prismTokens = container.querySelectorAll('.token').length;
        if (shikiSpans > 0 || prismTokens > 0) {
          return { hasCode: true, engine, shikiSpans, prismTokens };
        }
        return false;
      })()`,
      30_000,
    )
    assertions.push({
      name: 'code-highlight-render-offline',
      ok: codeRendered.hasCode && (codeRendered.shikiSpans > 0 || codeRendered.prismTokens > 0),
      detail: codeRendered,
    })

    // 2d. Dynamic locale switch en -> zh offline
    await app.cdp.evaluate(`
      localStorage.setItem('cloudspire-locale', 'zh');
      location.reload();
    `)
    const zhLoaded = await waitForFn<boolean>(
      app.cdp,
      `document.documentElement.lang === 'zh-CN' && /新建|会话|发送|设置|任务/.test(document.body.innerText)`,
      30_000,
    )
    assertions.push({ name: 'lazy-locale-switch-zh-offline', ok: Boolean(zhLoaded), detail: { zhLoaded } })

    const realAssetErrors = app.cdp.failedRequests.filter(
      r => !r.url.includes('update') && !r.url.includes('github') && !r.url.startsWith('ws://'),
    )
    assertions.push({
      name: 'zero-page-errors-and-asset-failures',
      ok: app.cdp.pageErrors.length === 0 && realAssetErrors.length === 0,
      detail: { pageErrors: app.cdp.pageErrors, consoleErrors: app.cdp.consoleErrors.slice(0, 10), failedRequests: realAssetErrors },
    })
  } finally {
    samplerStats = await app.cleanup()
  }

  assertions.push({
    name: 'zero-orphan-processes-after-exit',
    ok: !samplerStats.exitInfo || samplerStats.exitInfo.leftoverPids.length === 0,
    detail: samplerStats.exitInfo ?? null,
  })
  const mutations = sandbox.detectUserStateMutations()
  assertions.push({ name: 'zero-user-state-mutations', ok: mutations.length === 0, detail: mutations })
  sandbox.cleanup()

  mkdirSync(opts.out, { recursive: true })
  const report = {
    schemaVersion: 1,
    scenario: 'W1-offline-runtime',
    label: opts.label,
    appExe: opts.appExe,
    build: opts.build,
    status: assertions.every(a => a.ok) ? 'passed' : 'failed',
    assertions,
    measurementIssues: samplerStats.issues,
  }
  writeFileSync(join(opts.out, 'w1-offline.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`W1-offline (${opts.label}): ${report.status} (${assertions.filter(a => a.ok).length}/${assertions.length})`)
  if (report.status !== 'passed') {
    console.error(JSON.stringify(assertions.filter(a => !a.ok), null, 2))
    process.exitCode = 1
  }
}

// ---------------------------------------------------------------------------
// Mode 2: S2 Multi-Session (1 / 5 / 10 tabs × 1,000 msgs + Q&A + idle + switch + close)
// ---------------------------------------------------------------------------

async function runS2MultiTab(opts: ReturnType<typeof parseArgs>) {
  const assertions: Assertion[] = []
  const sandbox = createQualityGateSandbox({ label: `s2-${opts.label}`, seedProviders: false })
  seedDesktopUiSmokeProvider(sandbox.configDir)
  const workDir = join(sandbox.home, 'workspace')
  mkdirSync(workDir, { recursive: true })
  const projectDir = join(sandbox.configDir, 'projects', sanitizePath(workDir))
  mkdirSync(projectDir, { recursive: true })

  // Generate one deterministic 1,000-message fixture (seed 096) and clone into 10 sessions
  const templatePath = join(sandbox.home, 'template-1000.jsonl')
  await generateHistoryFixture({ messages: 1000, seed: 96 }, templatePath)
  const templateLines = readFileSync(templatePath, 'utf8').trim().split('\n')

  const sessionIds = Array.from({ length: 10 }, (_, idx) =>
    `22222222-2222-4222-8222-${String(idx + 1).padStart(12, '0')}`,
  )
  for (let i = 0; i < sessionIds.length; i++) {
    const sid = sessionIds[i]!
    const rewritten = [
      JSON.stringify({ type: 'session-meta', workDir, customTitle: `S2 Tab ${i + 1}` }),
      ...templateLines.map(line => {
        const entry = JSON.parse(line) as Record<string, unknown>
        entry.sessionId = sid
        entry.cwd = workDir
        return JSON.stringify(entry)
      }),
    ]
    writeFileSync(join(projectDir, `${sid}.jsonl`), rewritten.join('\n') + '\n')
  }

  const app = await launchPackagedApp({
    appExe: opts.appExe,
    sandbox,
    extraEnv: {
      CLAUDE_CLI_PATH: resolve('src/server/__tests__/fixtures/mock-sdk-cli.ts'),
      MOCK_SDK_PERSIST_TRANSCRIPT: '1',
    },
    maxSamplerMs: (opts.idleSeconds + 600) * 1000,
  })

  const scaleMetrics: Record<string, Record<string, unknown>> = {}
  let finalSummary: TreeSummary | undefined
  let issues: string[] = []
  try {
    const ask = async (marker: string) => {
      const inserted = await app.cdp.evaluate<boolean>(`(() => {
        const el = document.querySelector('[data-composer-editor]') || document.querySelector('textarea');
        if (!el) return false;
        el.focus();
        if (el.tagName === 'TEXTAREA') {
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          if (setter) setter.call(el, ${JSON.stringify(marker)}); else el.value = ${JSON.stringify(marker)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        document.execCommand('selectAll', false);
        document.execCommand('insertText', false, ${JSON.stringify(marker)});
        return true;
      })()`)
      if (!inserted) throw new Error('Missing composer for ' + marker)
      await Bun.sleep(150)
      const sentAt = performance.now()
      const clicked = await app.cdp.evaluate<boolean>(`(() => {
        const btn = document.querySelector('button[aria-label="Run"], button[aria-label="运行"], button[aria-label="Send"], button[title*="Send"], [data-testid="send-button"]');
        if (btn && !btn.disabled) { btn.click(); return true; }
        const el = document.querySelector('[data-composer-editor]') || document.querySelector('textarea');
        if (el) { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; }
        return false;
      })()`)
      if (!clicked) throw new Error('Cannot send ' + marker)
      await waitForFn(app.cdp, `document.body.innerText.includes(${JSON.stringify(`Echo: ${marker}`)})`, 60_000, 10)
      return performance.now() - sentAt
    }
    const openAndAskTabs = async (count: number) => {
      const tabs = sessionIds.slice(0, count).map((sid, idx) => ({
        sessionId: sid,
        title: `S2 Tab ${idx + 1}`,
        type: 'session',
      }))
      await app.cdp.evaluate(`
        localStorage.setItem('cloudspire-locale', 'en');
        localStorage.setItem('cloudspire-open-tabs', ${JSON.stringify(JSON.stringify({
          openTabs: tabs,
          activeTabId: tabs[0]!.sessionId,
        }))});
        location.reload();
      `)
      await waitForFn(app.cdp, `document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item').length >= ${count}`, 60_000)

      // Visit each tab in this scale batch and complete 1 Q&A turn
      for (let i = 0; i < count; i++) {
        const marker = `S2_QA_S${count}_T${i + 1}`
        await app.cdp.evaluate(`(() => {
          const tabs = [...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')];
          const tab = tabs[${i}];
          if (tab) tab.click();
          return Boolean(tab);
        })()`)
        await waitForFn(app.cdp, `Boolean(document.querySelector('[data-composer-editor], textarea'))`, 30_000)
        await Bun.sleep(400)
        scaleMetrics[marker] = { echoVisibleMs: await ask(marker) }
      }
      // Return to tab 1 (index 0) as the active tab and collect a 15s steady window
      await app.cdp.evaluate(`(() => {
        const tabs = [...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')];
        if (tabs[0]) tabs[0].click();
      })()`)
      const scaleStartIdx = app.sampler.current().length
      await Bun.sleep(15_000)
      const scaleSamples = app.sampler.current().slice(scaleStartIdx)
      const scaleSummary = scaleSamples.length
        ? summarizeTreeSamples(scaleSamples, { steadyWindowSeconds: 10, cpuSteadyWindowOnly: true, cores: cpus().length })
        : undefined
      const latest = scaleSamples.at(-1) ?? app.sampler.current().at(-1)
      return {
        steadyPrivateBytesMedian: scaleSummary?.steadyPrivateBytesMedian ?? latest?.privateBytes ?? 0,
        privateBytes: latest?.privateBytes ?? 0,
        workingSetBytes: latest?.workingSetBytes ?? 0,
        processCount: latest?.processCount ?? 0,
        cliCount: latest?.byClass.cli.count ?? 0,
        cpuPercent: scaleSummary?.cpuPercent ?? 0,
        byClass: latest?.byClass ?? {},
      }
    }

    for (const scale of [1, 5, 10]) {
      const snap = await openAndAskTabs(scale)
      scaleMetrics[`tabs_${scale}_active`] = snap
    }

    // Idle wait with Tab 1 active and Tabs 2..10 idle in background
    const idleStartIdx = app.sampler.current().length
    await Bun.sleep(opts.idleSeconds * 1000)
    const idleSamples = app.sampler.current().slice(idleStartIdx)
    const idleSteadySec = Math.min(180, opts.idleSeconds)
    const idleSummary = idleSamples.length
      ? summarizeTreeSamples(idleSamples, {
          steadyWindowSeconds: idleSteadySec,
          steadySkipInitialSeconds: Math.max(0, opts.idleSeconds - idleSteadySec),
          cpuSteadyWindowOnly: true,
          cores: cpus().length,
        })
      : undefined
    const postIdleLatest = idleSamples.at(-1)
    scaleMetrics['tabs_10_after_idle'] = {
      steadyPrivateBytesMedian: idleSummary?.steadyPrivateBytesMedian ?? 0,
      steadyWorkingSetBytesMedian: idleSummary?.steadyWorkingSetBytesMedian ?? 0,
      steadyCpuPercent: idleSummary?.cpuPercent ?? 0,
      steadyWindowSeconds: idleSteadySec,
      endPrivateBytes: postIdleLatest?.privateBytes ?? 0,
      endProcessCount: postIdleLatest?.processCount ?? 0,
      endCliCount: postIdleLatest?.byClass.cli.count ?? 0,
      byClass: postIdleLatest?.byClass ?? {},
      idleSeconds: opts.idleSeconds,
    }

    // Switch back to Tab 10 (index 9) after idle with high-precision (10ms) timing
    // and verify transcript + follow-up Q&A work after background release.
    const measureTabSwitch = async (tabIndex: number, expectedText: string) => {
      const started = performance.now()
      await app.cdp.evaluate(`(() => {
        const tabs = [...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')];
        if (tabs[${tabIndex}]) tabs[${tabIndex}].click();
      })()`)
      await waitForFn(app.cdp, `document.body.innerText.split('\\n').some(line => line.trim() === ${JSON.stringify(expectedText)})`, 30_000, 10)
      return performance.now() - started
    }

    const switchBackMs = await measureTabSwitch(9, 'Echo: S2_QA_S10_T10')
    // Run 3 warm round-trip switches to separate first-paint variance from steady latency
    const warmSwitchSamples: number[] = []
    for (let r = 0; r < 3; r++) {
      await measureTabSwitch(0, 'Echo: S2_QA_S10_T1')
      warmSwitchSamples.push(await measureTabSwitch(9, 'Echo: S2_QA_S10_T10'))
    }
    scaleMetrics['switch_back_tab10_ms'] = {
      value: switchBackMs,
      warmMedianMs: median(warmSwitchSamples),
      warmSamplesMs: warmSwitchSamples,
    }
    assertions.push({ name: 'background-tab-restores-after-idle', ok: true, detail: scaleMetrics['switch_back_tab10_ms'] })

    for (let tab = 1; tab <= 10; tab++) {
      const restoreMs = await measureTabSwitch(tab - 1, `Echo: S2_QA_S10_T${tab}`)
      const marker = `S2_QA_AFTER_IDLE_RECONNECT_T${tab}`
      const echoVisibleMs = await ask(marker)
      const response = await fetch(`${app.base}/api/sessions/${sessionIds[tab - 1]}/messages?mode=page&media=ref`)
      const page = await response.json() as { messages: Array<{ type: string; content: unknown }> }
      const replies = page.messages.filter(m => m.type === 'assistant').map(m => JSON.stringify(m.content))
      const intact = (text: string) => replies.filter(reply => reply.includes(JSON.stringify(text))).length === 1
      scaleMetrics[marker] = { restoreMs, echoVisibleMs }
      assertions.push({
        name: `tab-${tab}-followup-and-old-reply-after-idle`,
        ok: response.ok && intact('Echo: ' + marker) && intact(`Echo: S2_QA_S10_T${tab}`),
      })
    }

    // Close Tab 10 (index 9)
    await app.cdp.evaluate(`(() => {
      const tabs = [...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')];
      const tab = tabs[9];
      const btn = tab?.querySelector('button[aria-label^="Close "]') || tab?.querySelector('button');
      if (btn) btn.click();
    })()`)
    await waitForFn(app.cdp, `document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item').length === 9`, 15_000)
    await Bun.sleep(35_000)
    const afterClose = app.sampler.current().at(-1)
    scaleMetrics.tabs_9_after_close = { privateBytes: afterClose?.privateBytes, processes: afterClose?.processCount }
    assertions.push({ name: 'post-close-sample', ok: Boolean(afterClose && Date.now() - afterClose.wall < 5000) })
    assertions.push({ name: 'tab-closes-cleanly', ok: true })
  } catch (error) {
    assertions.push({ name: 'scenario-completed', ok: false, detail: String(error) })
  } finally {
    const cleaned = await app.cleanup()
    issues = cleaned.issues
    mkdirSync(opts.out, { recursive: true })
    writeFileSync(join(opts.out, 'S2-raw-samples.jsonl'), cleaned.samples.map(s => JSON.stringify(s)).join('\n') + '\n')
    assertions.push({ name: 'zero-orphan-processes-after-exit', ok: cleaned.exitInfo.leftoverPids.length === 0, detail: cleaned.exitInfo })
    if (cleaned.samples.length) finalSummary = summarizeTreeSamples(cleaned.samples, { cores: cpus().length })
  }

  const mutations = sandbox.detectUserStateMutations()
  assertions.push({ name: 'private-working-set-sampling-complete', ok: issues.length === 0, detail: issues })
  assertions.push({ name: 'zero-user-state-mutations', ok: mutations.length === 0, detail: mutations })

  mkdirSync(opts.out, { recursive: true })
  const report = {
    schemaVersion: 1,
    scenario: 'S2-multi-tab',
    label: opts.label,
    appExe: opts.appExe,
    build: opts.build,
    status: assertions.every(a => a.ok) ? 'passed' : 'failed',
    assertions,
    metrics: scaleMetrics,
    process: finalSummary,
  }
  writeFileSync(join(opts.out, 'S2.json'), `${JSON.stringify(report, null, 2)}\n`)
  await Bun.sleep(1500)
  try { sandbox.cleanup() } catch { /* Windows handle release race */ }
  console.log(`S2 (${opts.label}): ${report.status} tabs10_after_idle=${(((scaleMetrics['tabs_10_after_idle']?.endPrivateBytes as number) ?? 0) / 1048576).toFixed(1)}MiB cliCount=${String(scaleMetrics['tabs_10_after_idle']?.endCliCount ?? '?')}`)
  if (report.status !== 'passed') process.exitCode = 1
}

// ---------------------------------------------------------------------------
// Mode 3: S3 History UI (10k first-operable + page up 10 pages + 100k open & search)
// ---------------------------------------------------------------------------

async function runS3HistoryUi(opts: ReturnType<typeof parseArgs>) {
  const assertions: Assertion[] = []
  const sandbox = createQualityGateSandbox({ label: `s3-${opts.label}`, seedProviders: false })
  seedDesktopUiSmokeProvider(sandbox.configDir)
  const workDir = join(sandbox.home, 'workspace')
  mkdirSync(workDir, { recursive: true })
  const projectDir = join(sandbox.configDir, 'projects', sanitizePath(workDir))
  mkdirSync(projectDir, { recursive: true })

  if (!existsSync(opts.fixture10k)) await generateHistoryFixture({ messages: 10000, seed: 96 }, opts.fixture10k)
  if (!existsSync(opts.fixture100k)) await generateHistoryFixture({ messages: 100000, seed: 96 }, opts.fixture100k)

  const sidWarm = '33333333-3333-4333-8333-000000000001'
  const sid10k = '33333333-3333-4333-8333-000000010000'
  const sid100k = '33333333-3333-4333-8333-000000100000'
  writeFileSync(
    join(projectDir, `${sidWarm}.jsonl`),
    [
      JSON.stringify({ type: 'session-meta', workDir, customTitle: 'S3 Warmup' }),
      JSON.stringify({ type: 'user', uuid: 'w-u-1', timestamp: '2026-01-01T00:00:00.000Z', cwd: workDir, sessionId: sidWarm, message: { role: 'user', content: 'warmup' } }),
      JSON.stringify({ type: 'assistant', uuid: 'w-a-1', timestamp: '2026-01-01T00:00:01.000Z', cwd: workDir, sessionId: sidWarm, message: { role: 'assistant', content: [{ type: 'text', text: 'S3_WARMUP_READY' }] } }),
    ].join('\n') + '\n',
  )
  const copyFixture = (src: string, dst: string, sid: string, title: string) => {
    const raw = readFileSync(src, 'utf8')
    const firstNewline = raw.indexOf('\n')
    const firstLine = JSON.parse(firstNewline > 0 ? raw.slice(0, firstNewline) : raw) as {
      uuid?: string
      cwd?: string
      sessionId?: string
    }
    let rewritten = raw
    if (firstLine.cwd) {
      rewritten = rewritten.replaceAll(`"cwd":${JSON.stringify(firstLine.cwd)}`, `"cwd":${JSON.stringify(workDir)}`)
    }
    if (firstLine.sessionId) {
      rewritten = rewritten.replaceAll(`"sessionId":${JSON.stringify(firstLine.sessionId)}`, `"sessionId":${JSON.stringify(sid)}`)
    }
    const out = [
      JSON.stringify({ type: 'session-meta', workDir, customTitle: title }),
      rewritten.trimEnd(),
    ].join('\n')
    writeFileSync(dst, `${out}\n`)
    const firstReply = JSON.parse(raw.slice(firstNewline + 1, raw.indexOf('\n', firstNewline + 1))) as { uuid: string }
    const lastNewline = raw.trimEnd().lastIndexOf('\n')
    const lastLine = JSON.parse(lastNewline >= 0 ? raw.trimEnd().slice(lastNewline + 1) : raw) as { uuid?: string }
    return { firstReplyUuid: firstReply.uuid, firstUuid: firstLine.uuid ?? '', lastUuid: lastLine.uuid ?? '' }
  }
  const meta10k = copyFixture(opts.fixture10k, join(projectDir, `${sid10k}.jsonl`), sid10k, 'S3 10k History')
  const meta100k = copyFixture(opts.fixture100k, join(projectDir, `${sid100k}.jsonl`), sid100k, 'S3 100k History')

  const app = await launchPackagedApp({ appExe: opts.appExe, sandbox, maxSamplerMs: 1_300_000 })
  const metrics: Record<string, unknown> = {}
  let summary: TreeSummary | undefined
  let issues: string[] = []
  try {
    // Boot on a tiny warmup tab with 10k & 100k as unopened background tabs so we measure pure session-open latency without page reload noise
    await app.cdp.evaluate(`
      localStorage.setItem('cloudspire-locale', 'en');
      localStorage.setItem('cloudspire-open-tabs', ${JSON.stringify(JSON.stringify({
        openTabs: [
          { sessionId: sidWarm, title: 'S3 Warmup', type: 'session' },
          { sessionId: sid10k, title: 'S3 10k History', type: 'session' },
          { sessionId: sid100k, title: 'S3 100k History', type: 'session' },
        ],
        activeTabId: sidWarm,
      }))});
      location.reload();
    `)
    await waitForFn(app.cdp, `document.body.innerText.includes('S3_WARMUP_READY') && document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item').length >= 3`, 60_000, 100)
    await Bun.sleep(1500)

    const clickSessionTabIndex = async (index: number) => {
      const clicked = await app.cdp.evaluate<boolean>(`(() => {
        const tabs = [...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')];
        const tab = tabs[${index}];
        if (!tab) return false;
        tab.click();
        return true;
      })()`)
      if (!clicked) throw new Error(`Tab index ${index} not found`)
    }

    // 3a. Open 10k session (tab index 1) & measure pure first-operable latency
    const start10k = performance.now()
    await clickSessionTabIndex(1)
    await waitForFn(
      app.cdp,
      `document.body.innerText.includes('第 9999 条请求') && document.querySelectorAll('[data-chat-render-item-key]').length >= 2 && Boolean(document.querySelector('[data-composer-editor], textarea'))`,
      90_000,
      25,
    )
    const firstOperable10kMs = performance.now() - start10k
    const domNodes10k = await app.cdp.evaluate<number>(`document.getElementsByTagName('*').length`)
    const snap10k = app.sampler.current().at(-1)
    metrics.s3_10k_firstOperableMs = firstOperable10kMs
    metrics.s3_10k_domNodes = domNodes10k
    metrics.s3_10k_privateBytes = snap10k?.privateBytes ?? 0
    assertions.push({ name: '10k-first-operable', ok: firstOperable10kMs < 90_000, detail: { firstOperable10kMs, domNodes10k } })

    // Page up 10 pages via UI "Load earlier messages" button if paged
    let pagesClicked = 0
    const pageLatencies: number[] = []
    for (let p = 0; p < 10; p++) {
      await app.cdp.evaluate(`(() => {
        const scroller = document.querySelector('[data-chat-scroll-container]') || document.querySelector('.overflow-y-auto');
        if (scroller) scroller.scrollTop = 0;
      })()`)
      const btnReady = await waitForFn<boolean>(
        app.cdp,
        `Boolean([...document.querySelectorAll('button')].find(b => /Load earlier|earlier messages/i.test(b.textContent || '')))`,
        p === 0 ? 3000 : 15_000,
        50,
      ).catch(() => false)
      if (!btnReady) break
      const beforeScrollHeight = await app.cdp.evaluate<number>(`(() => {
        const scroller = document.querySelector('[data-chat-scroll-container]') || document.querySelector('.overflow-y-auto');
        return scroller ? scroller.scrollHeight : 0;
      })()`)
      const pStart = performance.now()
      await app.cdp.evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => /Load earlier|earlier messages/i.test(b.textContent || ''));
        if (btn) btn.click();
      })()`)
      await waitForFn(
        app.cdp,
        `(() => {
          const loading = /Loading earlier/i.test(document.body.innerText);
          if (loading) return false;
          const scroller = document.querySelector('[data-chat-scroll-container]') || document.querySelector('.overflow-y-auto');
          const sh = scroller ? scroller.scrollHeight : 0;
          const btn = [...document.querySelectorAll('button')].find(b => /Load earlier|earlier messages/i.test(b.textContent || ''));
          return sh > ${beforeScrollHeight} || Boolean(btn);
        })()`,
        30_000,
        50,
      )
      await Bun.sleep(100)
      pageLatencies.push(performance.now() - pStart)
      pagesClicked++
    }
    metrics.s3_10k_pagesClicked = pagesClicked
    metrics.s3_10k_pageLatenciesMs = pageLatencies

    // 3b. Open 100k session (tab index 2) & measure pure first-operable latency
    const start100k = performance.now()
    await clickSessionTabIndex(2)
    await waitForFn(
      app.cdp,
      `document.body.innerText.includes('第 99999 条请求') && document.querySelectorAll('[data-chat-render-item-key]').length >= 2 && Boolean(document.querySelector('[data-composer-editor], textarea'))`,
      120_000,
      25,
    )
    const firstOperable100kMs = performance.now() - start100k
    const domNodes100k = await app.cdp.evaluate<number>(`document.getElementsByTagName('*').length`)
    const snap100k = app.sampler.current().at(-1)
    metrics.s3_100k_firstOperableMs = firstOperable100kMs
    metrics.s3_100k_domNodes = domNodes100k
    metrics.s3_100k_privateBytes = snap100k?.privateBytes ?? 0
    assertions.push({ name: '100k-first-operable', ok: firstOperable100kMs < 120_000 && domNodes100k < 20_000, detail: { firstOperable100kMs, domNodes100k } })

    // Verify 100k HTTP paging (newest page + 10 older cursor pages) & zero duplicate IDs
    let cursor: string | null = null
    const seenIds = new Set<string>()
    let dup = false
    let httpPages = 0
    for (let i = 0; i < 11; i++) {
      const qs = new URLSearchParams({ mode: 'page', media: 'ref' })
      if (cursor) qs.set('cursor', cursor)
      const res = await fetch(`${app.base}/api/sessions/${sid100k}/messages?${qs}`)
      if (res.status !== 200) throw new Error(`100k page ${i} failed: ${res.status}`)
      const body = (await res.json()) as { messages: Array<{ id: string }>; page?: { nextCursor?: string | null } }
      for (const m of body.messages) {
        if (seenIds.has(m.id)) dup = true
        seenIds.add(m.id)
      }
      httpPages++
      cursor = body.page?.nextCursor ?? null
      if (!cursor) break
    }
    assertions.push({ name: '100k-paged-10-pages-no-duplicates', ok: httpPages >= 11 && !dup && seenIds.size > 0, detail: { httpPages, uniqueIds: seenIds.size, dup } })

    // Verify search finds start & end sentinels of 10k and 100k corpora
    const searchStart = await fetch(`${app.base}/api/search/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '第 1 条请求' }),
    })
    const searchEnd10k = await fetch(`${app.base}/api/search/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '第 9999 条请求' }),
    })
    const searchEnd100k = await fetch(`${app.base}/api/search/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '第 99999 条请求' }),
    })
    const startText = await searchStart.text()
    const end10kText = await searchEnd10k.text()
    const end100kText = await searchEnd100k.text()
    const start10kOk = searchStart.status === 200 && startText.includes(sid10k)
    const start100kOk = searchStart.status === 200 && startText.includes(sid100k)
    const end10kOk = searchEnd10k.status === 200 && end10kText.includes(sid10k)
    const end100kOk = searchEnd100k.status === 200 && end100kText.includes(sid100k)
    assertions.push({
      name: 'history-search-start-and-end',
      ok: start10kOk && start100kOk && end10kOk && end100kOk,
      detail: { start10kOk, start100kOk, end10kOk, end100kOk, meta10k, meta100k },
    })
    for (const [size, meta, last] of [['100k', meta100k, 99999], ['10k', meta10k, 9999]] as const) {
      for (const [index, uuid] of [[1, meta.firstReplyUuid], [last, meta.lastUuid]] as const) {
        const query = `第 ${index} 条请求`
        const sid = size === '100k' ? sid100k : sid10k
        const search = JSON.parse(index === 1 ? startText : size === '100k' ? end100kText : end10kText) as {
          results: Array<{ sessionId: string; title: string; matches: Array<{ messageId: string }> }>
        }
        const position = search.results.findIndex(row => row.sessionId === sid)
        const hit = search.results[position]
        if (!hit || hit.matches[0]?.messageId !== uuid) throw new Error('Unexpected search target for ' + size + '/' + index)
        const started = performance.now()
        await app.cdp.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`)
        await waitForFn(app.cdp, `(() => {
          const input = document.querySelector('[role="dialog"] input[type="text"]');
          if (!input) return false;
          input.focus();
          input.select();
          return document.activeElement === input;
        })()`, 10_000)
        await app.cdp.send('Input.insertText', { text: query })
        await waitForFn(app.cdp, `(() => {
          const rows = [...document.querySelectorAll('[role="dialog"] [role="option"]:not([data-search-result-kind])')];
          const result = rows[${position}];
          if (!result?.textContent.includes(${JSON.stringify(hit.title)}) || !result.textContent.includes(${JSON.stringify(query)})) return false;
          result.click();
          return true;
        })()`, 60_000)
        const key = await waitForFn<string>(app.cdp, `(() => {
          const el = document.querySelector('.chat-render-item--navigation-target');
          const key = el?.dataset.chatRenderItemKey;
          if (!el || !el.innerText.includes(${JSON.stringify(query)})) return false;
          const rect = el.getBoundingClientRect();
          const id = ${JSON.stringify(uuid)};
          const active = JSON.parse(localStorage.getItem('cloudspire-open-tabs') || '{}').activeTabId;
          return active === ${JSON.stringify(sid)} && (key === id || key === id + '-block-0') && rect.top < innerHeight && rect.bottom > 0 && key;
        })()`, 180_000, 25)
        metrics[`s3_${size}_jump_${index}`] = { key, uuid, ms: performance.now() - started }
        assertions.push({ name: `history-${size}-jump-highlight-${index}`, ok: Boolean(key) })
      }
    }
  } catch (error) {
    metrics.jumpFailure = await app.cdp.evaluate(`({
      query: document.querySelector('[role="dialog"] input')?.value,
      rows: [...document.querySelectorAll('[role="dialog"] [role="option"]')].map(node => node.innerText.slice(0, 160)),
      active: JSON.parse(localStorage.getItem('cloudspire-open-tabs') || '{}').activeTabId,
      highlighted: document.querySelector('.chat-render-item--navigation-target')?.dataset.chatRenderItemKey,
    })`).catch(() => null)
    assertions.push({ name: 'scenario-completed', ok: false, detail: String(error) })
  } finally {
    const cleaned = await app.cleanup()
    issues = cleaned.issues
    mkdirSync(opts.out, { recursive: true })
    writeFileSync(join(opts.out, 'S3-raw-samples.jsonl'), cleaned.samples.map(s => JSON.stringify(s)).join('\n') + '\n')
    assertions.push({ name: 'zero-orphan-processes-after-exit', ok: cleaned.exitInfo.leftoverPids.length === 0, detail: cleaned.exitInfo })
    if (cleaned.samples.length) summary = summarizeTreeSamples(cleaned.samples, { cores: cpus().length })
  }

  const mutations = sandbox.detectUserStateMutations()
  assertions.push({ name: 'private-working-set-sampling-complete', ok: issues.length === 0, detail: issues })
  assertions.push({ name: 'zero-user-state-mutations', ok: mutations.length === 0, detail: mutations })

  mkdirSync(opts.out, { recursive: true })
  const report = {
    schemaVersion: 1,
    scenario: 'S3-history-ui',
    label: opts.label,
    appExe: opts.appExe,
    build: opts.build,
    status: assertions.every(a => a.ok) ? 'passed' : 'failed',
    assertions,
    metrics,
    process: summary,
  }
  writeFileSync(join(opts.out, 'S3-ui.json'), `${JSON.stringify(report, null, 2)}\n`)
  await Bun.sleep(1500)
  try { sandbox.cleanup() } catch { /* Windows handle release race */ }
  console.log(`S3-ui (${opts.label}): ${report.status} 10k=${(metrics.s3_10k_firstOperableMs as number)?.toFixed(0)}ms 100k=${(metrics.s3_100k_firstOperableMs as number)?.toFixed(0)}ms`)
  if (report.status !== 'passed') process.exitCode = 1
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.mode === 'w1-offline') await runW1Offline(opts)
  else if (opts.mode === 's2-multi-tab') await runS2MultiTab(opts)
  else await runS3HistoryUi(opts)
}

await main()
