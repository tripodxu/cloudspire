import { benchmarkServerCommand, measureBuild } from './packaged-build'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { createServer as createTcpServer, connect as connectTcp, type Server as TcpServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { tmpdir, cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { WebSocket as WsClient } from 'ws'
import { createQualityGateSandbox, applyUserStateGuard } from '../quality-gate/sandbox'
import {
  agentBrowserCommand,
  buildDesktopSmokeBrowserEnv,
  cleanupAgentBrowserSession,
  cleanupBrowserProfileProcesses,
  DESKTOP_SMOKE_COMPOSER_SELECTOR,
  DESKTOP_SMOKE_RUN_SELECTOR,
  desktopSmokeAppUrl,
  getPort,
  pipeToFile,
  removeDesktopSmokeTree,
  resolveAgentBrowserExecutable,
  resolveDesktopViteExecutable,
  runLoggedCommand,
  stopDesktopSmokeProcess,
  waitForHttp,
} from '../quality-gate/desktop-smoke/execute'
import { buildDesktopUiSmokePrompt, DESKTOP_UI_SMOKE_ALLOW_SELECTOR, seedDesktopUiSmokeProvider } from '../quality-gate/desktop-smoke/deterministic'
import { median, ProcessTreeTracker, startProcessTreeSampler, summarizeTreeSamples, type ProcessSnapshot, type TreeSample, type TreeSummary } from './process-tree-sampler'
import { terminateAppProcessTree } from './windows-process-control'

type Scenario = 'S5' | 'S6'
type Options = {
  scenario: Scenario
  label: 'baseline' | 'candidate'
  out: string
  streamSeconds: number
  soakCycles: number
  cycleSeconds: number
  idleMinutes: number
  smoke: boolean
  appExe?: string
  commit?: string
  packageSha256?: string
  installer?: string
}
type BrowserResult = { stdout: string; stderr: string; exitCode: number }
type Assertion = { name: string; ok: boolean; detail?: unknown }
type HistoryMessage = {
  id?: string
  type?: string
  role?: string
  content?: unknown
  message?: { role?: string; content?: unknown }
}

export function parseStressArgs(argv: string[]): Options {
  const map = new Map<string, string>()
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === '--smoke') { map.set(arg, 'true'); continue }
    if (!arg.startsWith('--')) throw new Error(`Unknown argument ${arg}`)
    const value = argv[++index]
    if (!value) throw new Error(`${arg} requires a value`)
    map.set(arg, value)
  }
  const scenario = map.get('--scenario') as Scenario
  if (scenario !== 'S5' && scenario !== 'S6') throw new Error('--scenario must be S5 or S6')
  const label = map.get('--label') ?? 'candidate'
  if (label !== 'baseline' && label !== 'candidate') throw new Error('--label must be baseline or candidate')
  const positive = (name: string, fallback: number) => {
    const value = Number(map.get(name) ?? fallback)
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`)
    return value
  }
  const smoke = map.get('--smoke') === 'true'
  const appExeRaw = map.get('--app-exe')
  const options: Options = {
    scenario,
    label,
    out: resolve(map.get('--out') ?? ''),
    streamSeconds: positive('--stream-seconds', smoke ? 3 : 60),
    soakCycles: positive('--cycles', smoke ? 3 : 120),
    cycleSeconds: positive('--cycle-seconds', smoke ? 1 : 60),
    idleMinutes: positive('--idle-minutes', smoke ? 1 : 10),
    smoke,
    ...(appExeRaw ? { appExe: resolve(appExeRaw) } : {}),
    installer: map.get('--installer'),
    ...(map.get('--commit') ? { commit: map.get('--commit') } : {}),
    ...(map.get('--package-sha256') ? { packageSha256: map.get('--package-sha256') } : {}),
  }
  if (options.appExe && !existsSync(options.appExe)) {
    throw new Error(`--app-exe not found: ${options.appExe}`)
  }
  if (!smoke && (options.streamSeconds !== 60 || options.soakCycles !== 120 || options.cycleSeconds !== 60 || options.idleMinutes !== 10)) {
    throw new Error('Formal runs require S5=60 seconds and S6=120 one-minute cycles plus 10 idle minutes; use --smoke only for preflight')
  }
  if (!existsSync(options.out)) mkdirSync(options.out, { recursive: true })
  return options
}

function bootstrapTabs(tabs: Array<{ sessionId: string; title: string }>, activeTabId: string) {
  return [
    `localStorage.setItem('cloudspire-locale','en')`,
    `localStorage.setItem('cloudspire-open-tabs',${JSON.stringify(JSON.stringify({ openTabs: tabs.map(tab => ({ ...tab, type: 'session' })), activeTabId }))})`,
    `localStorage.removeItem('cloudspire-session-runtime')`,
  ].join(';')
}

function parseBrowserJson<T>(result: BrowserResult): T {
  const start = result.stdout.indexOf('{')
  const end = result.stdout.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error(`Browser returned no JSON object: ${result.stdout}\n${result.stderr}`)
  return JSON.parse(result.stdout.slice(start, end + 1)) as T
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
}

async function createSession(base: string, workDir: string, title: string) {
  const response = await fetch(`${base}/api/sessions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workDir }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`create session failed: ${response.status} ${await response.text()}`)
  const session = await response.json() as { sessionId: string }
  const patched = await fetch(`${base}/api/sessions/${session.sessionId}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!patched.ok) throw new Error(`title session failed: ${patched.status}`)
  return { sessionId: session.sessionId, title }
}

async function readFullHistory(base: string, sessionId: string) {
  const messages: HistoryMessage[] = []
  const ids: string[] = []
  const cursors: string[] = []
  let cursor: string | null = null
  do {
    const path = cursor
      ? `/api/sessions/${sessionId}/messages?${new URLSearchParams({ cursor })}`
      : `/api/sessions/${sessionId}/messages?mode=full`
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`history ${sessionId} failed: ${response.status}`)
    const body = await response.json() as { messages?: HistoryMessage[]; page?: { nextCursor?: string | null } }
    if (!Array.isArray(body.messages)) throw new Error(`history ${sessionId} has no messages array`)
    for (const message of body.messages) {
      if (typeof message.id !== 'string') throw new Error(`history ${sessionId} contains a message without id`)
      ids.push(message.id)
    }
    messages.push(...body.messages)
    const next = body.page?.nextCursor ?? null
    if (next !== null && (typeof next !== 'string' || cursors.includes(next))) throw new Error(`invalid/cyclic cursor for ${sessionId}`)
    if (next) cursors.push(next)
    cursor = next
  } while (cursor)
  if (new Set(ids).size !== ids.length) throw new Error(`duplicate history IDs for ${sessionId}`)
  return { messages, ids, cursors, idsDigest: createHash('sha256').update(ids.join('\n')).digest('hex') }
}

function assistantText(history: Awaited<ReturnType<typeof readFullHistory>>) {
  return history.messages
    .filter(message => message.type === 'assistant' || (!message.type && (message.role ?? message.message?.role) === 'assistant'))
    .map(message => textFromContent(message.content ?? message.message?.content))
}

function sampleWindowsOnce(rootDir: string): ProcessSnapshot {
  const result = spawnSync('powershell', [
    '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(rootDir, 'scripts', 'perf', 'sample-windows-processes.ps1'),
    '-RootPid', '0', '-MaxDurationMs', '1', '-IntervalMs', '1000',
  ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 })
  if (result.status !== 0 || result.error) throw new Error(`process sample failed: ${result.error ?? result.stderr}`)
  const line = result.stdout.split(/\r?\n/).find(line => line.trim().startsWith('{'))
  if (!line) throw new Error(`process sample returned no JSON: ${result.stderr}`)
  const snapshot = JSON.parse(line) as ProcessSnapshot
  if (snapshot.error || snapshot.measurement?.error || (snapshot.measurement?.missingPids.length ?? 0) > 0) {
    throw new Error(`process sample incomplete: ${snapshot.error ?? snapshot.measurement?.error ?? snapshot.measurement?.missingPids.join(',')}`)
  }
  return snapshot
}

function browserRoot(snapshot: ProcessSnapshot, profileDir: string) {
  const profile = profileDir.toLowerCase()
  return snapshot.processes.find(process => /chrome|msedge/i.test(process.name) && !process.cmd.includes('--type=') && process.cmd.toLowerCase().includes(profile))?.pid
}

function sumSummaries(summaries: TreeSummary[]) {
  return {
    method: 'sum of per-process-tree peaks (conservative upper bound; trees sampled independently)',
    peakPrivateBytes: summaries.reduce((sum, summary) => sum + summary.peakPrivateBytes, 0),
    peakWorkingSetBytes: summaries.reduce((sum, summary) => sum + summary.peakWorkingSetBytes, 0),
    steadyPrivateBytesMedian: Math.round(median(summaries.map(summary => summary.steadyPrivateBytesMedian))),
    cpuPercent: summaries.reduce((sum, summary) => sum + summary.cpuPercent, 0),
    processCountMax: summaries.reduce((sum, summary) => sum + summary.processCountMax, 0),
    handlesMax: summaries.reduce((sum, summary) => sum + summary.handlesMax, 0),
    trees: summaries,
  }
}

function combinedCurrent(samples: TreeSample[]) {
  return {
    privateBytes: samples.reduce((sum, sample) => sum + sample.privateBytes, 0),
    workingSetBytes: samples.reduce((sum, sample) => sum + sample.workingSetBytes, 0),
    handles: samples.reduce((sum, sample) => sum + sample.handles, 0),
    threads: samples.reduce((sum, sample) => sum + sample.threads, 0),
    processCount: samples.reduce((sum, sample) => sum + sample.processCount, 0),
    processes: samples.flatMap(sample => sample.processes),
  }
}

function monotonicAccumulation(values: number[], tolerance: number) {
  const delta = values.at(-1)! - values[0]!
  return delta > tolerance && values.every((value, index) => index === 0 || value >= values[index - 1]!)
}

type NetworkCutProxy = {
  port: number
  setOffline: (offline: boolean) => void
  close: () => Promise<void>
  activeConnections: () => number
}

async function startNetworkCutProxy(targetPort: number, preferredPort = 0): Promise<NetworkCutProxy> {
  const sockets = new Set<Socket>()
  let offline = false
  const resetSocket = (socket: Socket) => {
    const resettable = socket as Socket & { resetAndDestroy?: () => void }
    if (typeof resettable.resetAndDestroy === 'function') resettable.resetAndDestroy()
    else socket.destroy()
  }
  const server: TcpServer = createTcpServer((client) => {
    if (offline) {
      client.destroy()
      return
    }
    const upstream = connectTcp(targetPort, '127.0.0.1')
    sockets.add(client)
    sockets.add(upstream)
    const cleanup = () => {
      sockets.delete(client)
      sockets.delete(upstream)
      client.destroy()
      upstream.destroy()
    }
    client.on('error', cleanup)
    upstream.on('error', cleanup)
    client.on('close', cleanup)
    upstream.on('close', cleanup)
    client.pipe(upstream)
    upstream.pipe(client)
  })
  if (preferredPort > 0) {
    try {
      server.listen(preferredPort, '127.0.0.1')
      await once(server, 'listening')
    } catch {
      // Fall through to an ephemeral port when the preferred one is occupied.
    }
  }
  if (!server.listening) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Network cut proxy did not bind a TCP port')
  return {
    port: address.port,
    setOffline(next: boolean) {
      offline = next
      if (next) {
        for (const socket of [...sockets]) resetSocket(socket)
        sockets.clear()
      }
    },
    activeConnections: () => sockets.size,
    async close() {
      for (const socket of [...sockets]) resetSocket(socket)
      sockets.clear()
      server.close()
      await once(server, 'close')
    },
  }
}

export function evaluateSoak(rounds: Array<{ cycle: number; privateBytes: number; processCount: number; handles: number; listeners: number }>) {
  const early = rounds.filter(round => round.cycle >= 21 && round.cycle <= 40)
  const late = rounds.filter(round => round.cycle >= 101 && round.cycle <= 120)
  const earlyMedian = median(early.map(round => round.privateBytes))
  const lateMedian = median(late.map(round => round.privateBytes))
  const budget = Math.max(32 * 1024 * 1024, earlyMedian * 0.1)
  return {
    earlyMedianPrivateBytes: earlyMedian,
    lateMedianPrivateBytes: lateMedian,
    deltaPrivateBytes: lateMedian - earlyMedian,
    allowedDeltaPrivateBytes: budget,
    memoryWithinGate: early.length === 20 && late.length === 20 && lateMedian - earlyMedian <= budget,
    sustainedProcessGrowth: monotonicAccumulation(late.map(round => round.processCount), Math.max(2, median(early.map(round => round.processCount)) * 0.1)),
    sustainedHandleGrowth: monotonicAccumulation(late.map(round => round.handles), Math.max(10, median(early.map(round => round.handles)) * 0.1)),
    sustainedListenerGrowth: monotonicAccumulation(late.map(round => round.listeners), Math.max(5, median(early.map(round => round.listeners)) * 0.1)),
  }
}

async function runPackagedElectronS6(options: Options) {
  const rootDir = process.cwd()
  const appExe = options.appExe!
  const build = measureBuild(appExe, options.commit ?? '', options.installer)
  if (!options.smoke && (!build.packageSha256 || !/^[a-f0-9]{40}$/i.test(build.commit))) {
    throw new Error('Formal packaged S6 requires --installer and --commit')
  }
  if (options.packageSha256 && options.packageSha256.toLowerCase() !== build.packageSha256) {
    throw new Error('Installer does not match --package-sha256')
  }
  const telemetryPath = join(rootDir, 'scripts', 'perf', 'browser-telemetry.js')
  if (!existsSync(telemetryPath)) throw new Error('browser telemetry script is required')
  const telemetrySource = readFileSync(telemetryPath, 'utf8')
  const artifactDir = options.out
  mkdirSync(artifactDir, { recursive: true })
  const workRoot = mkdtempSync(join(tmpdir(), 'cloudspire-perf-s6-electron-'))
  const userDataDir = join(workRoot, 'userData')
  mkdirSync(userDataDir, { recursive: true })

  const sandbox = createQualityGateSandbox({
    label: 'perf-s6-electron',
    seedProviders: false,
    envOverrides: {
      CLAUDE_CLI_PATH: resolve(rootDir, 'src/server/__tests__/fixtures/mock-sdk-cli.ts'),
      MOCK_SDK_PERSIST_TRANSCRIPT: '1',
      CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1',
      CLOUDSPIRE_DISABLE_UPDATE_CHECK: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      DISABLE_AUTOUPDATER: '1',
    },
  })
  seedDesktopUiSmokeProvider(sandbox.configDir)

  const debugPort = await getPort()
  const child = spawn(
    appExe,
    [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${userDataDir}`, '--no-sandbox'],
    {
      cwd: workRoot,
      env: { ...sandbox.env, ELECTRON_ENABLE_LOGGING: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const appLog = join(artifactDir, 'electron.log')
  child.stdout?.on('data', chunk => appendFileSync(appLog, String(chunk)))
  child.stderr?.on('data', chunk => appendFileSync(appLog, String(chunk)))

  type CdpConn = {
    send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
    evaluate: <T = unknown>(expression: string) => Promise<T>
    close: () => void
  }
  const connectCdp = async (): Promise<CdpConn> => {
    const deadline = Date.now() + 90_000
    let wsUrl = ''
    while (Date.now() < deadline) {
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1500) })).json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>
        const page = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break }
      } catch { /* booting */ }
      await Bun.sleep(150)
    }
    if (!wsUrl) throw new Error('Packaged Electron CDP target did not appear')
    const ws = new WsClient(wsUrl)
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej) })
    let nextId = 1
    const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>()
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } }
      if (msg.id === undefined) return
      const w = pending.get(msg.id)
      if (!w) return
      pending.delete(msg.id)
      if (msg.error) w.reject(new Error(msg.error.message ?? 'CDP error'))
      else w.resolve(msg.result ?? {})
    })
    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolveSend, rejectSend) => {
        const id = nextId++
        pending.set(id, { resolve: resolveSend, reject: rejectSend })
        ws.send(JSON.stringify({ id, method, params }))
      })
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Performance.enable')
    const evaluate = async <T = unknown>(expression: string): Promise<T> => {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (res.exceptionDetails) throw new Error(`CDP evaluate failed: ${JSON.stringify(res.exceptionDetails)}`)
      return (res.result as { value?: T } | undefined)?.value as T
    }
    return { send, evaluate, close: () => { try { ws.close() } catch { /* ignore */ } } }
  }

  const waitForFn = async (cdp: CdpConn, expr: string, timeoutMs = 60_000, pollMs = 100) => {
    const deadline = Date.now() + timeoutMs
    let last: unknown
    while (Date.now() < deadline) {
      try {
        const val = await cdp.evaluate(expr)
        if (val) return val
        last = val
      } catch (err) {
        last = String(err)
      }
      await Bun.sleep(pollMs)
    }
    throw new Error(`waitForFn timed out (${timeoutMs}ms): ${expr.slice(0, 120)}; last=${JSON.stringify(last)}`)
  }

  const result: Record<string, unknown> = {
    schemaVersion: 1,
    scenario: 'S6',
    runtime: 'packaged-electron',
    appExe,
    ...(options.commit ? { commit: options.commit } : {}),
    build,
    packageSha256: build.packageSha256,
    label: options.label,
    mode: options.smoke ? 'smoke-not-acceptance' : 'formal',
    startedAt: new Date().toISOString(),
    options,
    assertions: [] as Assertion[],
  }
  const assertions = result.assertions as Assertion[]
  let cdp: CdpConn | undefined

  try {
    cdp = await connectCdp()
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: telemetrySource })

    // Discover compiled sidecar server port from live process tree
    let serverPort = 0
    const portDeadline = Date.now() + 60_000
    while (!serverPort && Date.now() < portDeadline) {
      const snap = sampleWindowsOnce(rootDir)
      for (const proc of snap.processes) {
        if (proc.cmd && /claude-sidecar/i.test(proc.cmd) && /\bserver\b/i.test(proc.cmd)) {
          const m = proc.cmd.match(/--port\s+(\d+)/)
          if (m) serverPort = Number(m[1])
        }
      }
      if (!serverPort) await Bun.sleep(200)
    }
    if (!serverPort) throw new Error('Packaged sidecar server port not detected')
    const base = `http://127.0.0.1:${serverPort}`
    await waitForHttp(`${base}/health`, 60_000)

    await cdp.evaluate(`localStorage.setItem('cloudspire-locale', 'en'); location.reload();`)
    await waitForFn(cdp, `Boolean(document.querySelector('${DESKTOP_SMOKE_COMPOSER_SELECTOR}'))`, 60_000)
    await cdp.evaluate(telemetrySource)
    await waitForFn(cdp, `Boolean(window.__cloudspirePerfTelemetry)`, 15_000)

    const tracker = new ProcessTreeTracker(child.pid!)
    result.processRoots = { electron: child.pid }

    const project = join(workRoot, 'project-soak')
    cpSync(join(rootDir, 'scripts/quality-gate/agent-flow/fixtures/workspace'), project, { recursive: true })
    const session = await createSession(base, project, `PERF S6 ${process.pid}`)
    const title = session.title
    const storage = () => {
      let bytes = 0
      let files = 0
      for (const file of readdirSync(workRoot, { recursive: true, withFileTypes: true })) {
        if (!file.isFile()) continue
        const stat = statSync(join(file.parentPath, file.name), { throwIfNoEntry: false })
        if (stat) {
          bytes += stat.size
          files++
        }
      }
      return { files, bytes }
    }
    const cyclesPath = join(options.out, 'cycles.jsonl')
    const rounds: Array<Record<string, unknown> & { cycle: number; privateBytes: number; processCount: number; handles: number; listeners: number }> = []
    const garbageCollections: boolean[] = []
    let previousMutations = (await cdp.evaluate<{ mutations?: number }>(`window.__cloudspirePerfTelemetry.snapshot()`)).mutations ?? 0

    const runCdpGc = async () => {
      try {
        await cdp!.send('HeapProfiler.collectGarbage')
        await cdp!.send('Memory.simulatePressureNotification', { level: 'critical' })
        return true
      } catch {
        return false
      }
    }

    const collectPerfMetrics = async () => {
      try {
        const res = await cdp!.send('Performance.getMetrics')
        const list = (res.metrics as Array<{ name: string; value: number }> | undefined) ?? []
        const picked: Record<string, number> = {}
        for (const m of list) {
          if (['Documents', 'Frames', 'JSEventListeners', 'Nodes', 'LayoutCount', 'RecalcStyleCount', 'JSHeapUsedSize', 'JSHeapTotalSize'].includes(m.name)) {
            picked[m.name] = m.value
          }
        }
        return picked
      } catch {
        return {}
      }
    }

    for (let cycle = 1; cycle <= options.soakCycles; cycle++) {
      const cycleStarted = Date.now()
      // Chromium may skip every content-visibility:auto row in an occluded
      // window. Exercise the foreground reader, retaining the innerText check.
      await cdp.send('Page.bringToFront')
      await waitForFn(cdp, "document.visibilityState === 'visible'", 10_000)
      const refreshed = await cdp.evaluate<string>(`(() => { const button = [...document.querySelectorAll('button[aria-label]')].find(node => node.getAttribute('aria-label') === 'Refresh sessions'); if (!button) return 'missing'; button.click(); return 'clicked' })()`)
      if (refreshed !== 'clicked') throw new Error('Sidebar refresh button not found')
      await waitForFn(cdp, `Boolean(document.querySelector('[data-sidebar-session-id="${session.sessionId}"] button'))`, 30_000)
      await cdp.evaluate(`document.querySelector('[data-sidebar-session-id="${session.sessionId}"] button').click()`)
      await waitForFn(cdp, `[...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')].some(node => node.textContent.includes(${JSON.stringify(title)})) && Boolean(document.querySelector('[data-testid="session-tab-panel"] ${DESKTOP_SMOKE_COMPOSER_SELECTOR}'))`, 30_000)

      const prompt = `SOAK_CYCLE_${cycle}_PRESERVE_UTF8_中文_🙂`
      const inserted = await cdp.evaluate<boolean>(`(() => {
        const panel = document.querySelector('[data-testid="session-tab-panel"]') || document;
        const el = panel.querySelector('${DESKTOP_SMOKE_COMPOSER_SELECTOR}') || document.querySelector('${DESKTOP_SMOKE_COMPOSER_SELECTOR}');
        if (!el) return false;
        el.focus();
        document.execCommand('selectAll', false);
        document.execCommand('insertText', false, ${JSON.stringify(prompt)});
        return (el.value ?? el.innerText ?? el.textContent) === ${JSON.stringify(prompt)};
      })()`)
      if (!inserted) throw new Error(`cycle ${cycle}: composer text mismatch`)
      await waitForFn(cdp, `(() => {
        const btn = document.querySelector('${DESKTOP_SMOKE_RUN_SELECTOR}');
        return btn && !btn.disabled;
      })()`, 10_000)
      const sentAt = performance.now()
      const clicked = await cdp.evaluate<boolean>(`(() => {
        const panel = document.querySelector('[data-testid="session-tab-panel"]') || document;
        const btn = panel.querySelector('${DESKTOP_SMOKE_RUN_SELECTOR}') || document.querySelector('${DESKTOP_SMOKE_RUN_SELECTOR}');
        if (btn && !btn.disabled) { window.__cloudspirePerfTelemetry.countSubmission(); btn.click(); return true; }
        return false;
      })()`)
      if (!clicked) throw new Error(`cycle ${cycle}: Run click failed`)
      try {
        await waitForFn(cdp, `document.body.innerText.includes(${JSON.stringify(`Echo: ${prompt}`)})`, 60_000)
      } catch (error) {
        const persisted = await readFullHistory(base, session.sessionId)
        result.timeout = {
          cycle, inserted, clicked,
          panel: await cdp.evaluate(`(() => {
            const scroller = document.querySelector('.chat-scroll-area')
            const rows = [...(scroller?.querySelectorAll('[data-chat-render-item-key]') || [])]
            const last = rows.at(-1)
            return {
              visibility: document.visibilityState, focused: document.hasFocus(),
              rows: rows.length, scrollHeight: scroller?.scrollHeight,
              scrollTop: scroller?.scrollTop, clientHeight: scroller?.clientHeight,
              echoInDom: last?.textContent.includes(${JSON.stringify('Echo: ' + prompt)}),
              contentVisibility: last && getComputedStyle(last).contentVisibility,
              painted: last?.firstElementChild?.checkVisibility?.({ contentVisibilityAuto: true, visibilityProperty: true }),
              rect: last?.getBoundingClientRect().toJSON(),
            }
          })()`).catch(() => null),
          userPersisted: persisted.messages.some(m => (m.type ?? m.role ?? m.message?.role) === 'user' &&
            textFromContent(m.content ?? m.message?.content).includes(prompt)),
          echoPersisted: assistantText(persisted).includes(`Echo: ${prompt}`),
        }
        throw error
      }
      const echoVisibleMs = performance.now() - sentAt

      const history = await readFullHistory(base, session.sessionId)
      const output = assistantText(history).find(text => text.includes(prompt))
      if (output !== `Echo: ${prompt}`) throw new Error(`cycle ${cycle} response mismatch`)

      await cdp.evaluate(`(() => {
        const btn = document.querySelector('[data-testid="tab-bar"] .tab-strip-item button[aria-label^="Close "]');
        if (btn) btn.click();
      })()`)
      await waitForFn(cdp, `![...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')].some(node => node.textContent.includes(${JSON.stringify(title)}))`, 30_000)
      await Bun.sleep(200)

      const gcOk = await runCdpGc()
      garbageCollections.push(gcOk)
      const snapshot = sampleWindowsOnce(rootDir)
      const sample = tracker.push(snapshot)
      const perfMetrics = await collectPerfMetrics()
      const telemetryValue = await cdp.evaluate<{ listeners?: number; connectedListeners?: number; detachedListeners?: number; mutations?: number; timeouts?: number; intervals?: number; animationFrames?: number; domNodes?: number; heapBytes?: number | null }>(`window.__cloudspirePerfTelemetry.snapshot()`)
      const totalMutations = telemetryValue.mutations ?? 0
      const activeListeners = telemetryValue.connectedListeners ?? telemetryValue.listeners ?? -1
      const round = {
        cycle,
        echoVisibleMs,
        storage: storage(),
        startedAt: new Date(cycleStarted).toISOString(),
        finishedAt: new Date().toISOString(),
        sessionId: session.sessionId,
        historyIdsDigest: history.idsDigest,
        responseDigest: createHash('sha256').update(output).digest('hex'),
        privateBytes: sample.privateBytes,
        workingSetBytes: sample.workingSetBytes,
        handles: sample.handles,
        threads: sample.threads,
        processCount: sample.processCount,
        byClass: sample.byClass,
        processes: sample.processes,
        listeners: telemetryValue.listeners ?? activeListeners,
        activeListeners,
        rawListeners: telemetryValue.listeners ?? -1,
        detachedListeners: telemetryValue.detachedListeners ?? -1,
        cycleMutations: Math.max(0, totalMutations - previousMutations),
        domNodes: telemetryValue.domNodes ?? null,
        timeouts: telemetryValue.timeouts ?? -1,
        intervals: telemetryValue.intervals ?? -1,
        animationFrames: telemetryValue.animationFrames ?? -1,
        jsHeapBytes: telemetryValue.heapBytes ?? perfMetrics.JSHeapUsedSize ?? null,
        cdpMetrics: perfMetrics,
        telemetry: telemetryValue,
        durationMs: Date.now() - cycleStarted,
      }
      previousMutations = totalMutations
      rounds.push(round)
      appendFileSync(cyclesPath, `${JSON.stringify(round)}\n`)
      const waitMs = Math.max(0, cycleStarted + options.cycleSeconds * 1000 - Date.now())
      if (waitMs) await Bun.sleep(waitMs)
    }

    assertions.push({
      name: 's6-garbage-collection-before-sampling',
      ok: garbageCollections.length === options.soakCycles && garbageCollections.every(Boolean),
      detail: { cycles: garbageCollections.filter(Boolean).length, total: options.soakCycles },
    })
    result.cycles = rounds
    const evaluation = options.smoke ? { skippedForSmoke: true } : evaluateSoak(rounds)
    result.soakGate = evaluation
    assertions.push({
      name: 'all-cycles-complete-in-order',
      ok: rounds.length === options.soakCycles && rounds.every((round, index) => round.cycle === index + 1 && round.listeners >= 0),
      detail: { rounds: rounds.length },
    })
    if (!options.smoke) {
      const gate = evaluation as ReturnType<typeof evaluateSoak>
      assertions.push({ name: 'G6-memory', ok: gate.memoryWithinGate, detail: gate })
      assertions.push({ name: 'G6-no-sustained-resource-accumulation', ok: !gate.sustainedProcessGrowth && !gate.sustainedHandleGrowth && !gate.sustainedListenerGrowth, detail: gate })
    }

    const idle: Array<Record<string, unknown>> = []
    for (let minute = 1; minute <= options.idleMinutes; minute++) {
      await Bun.sleep(options.smoke ? 1000 : 60_000)
      garbageCollections.push(await runCdpGc())
      const snapshot = sampleWindowsOnce(rootDir)
      const sample = tracker.push(snapshot)
      const perfMetrics = await collectPerfMetrics()
      const telemetry = await cdp.evaluate(`window.__cloudspirePerfTelemetry.snapshot()`)
      idle.push({
        minute,
        storage: storage(),
        at: new Date().toISOString(),
        privateBytes: sample.privateBytes,
        workingSetBytes: sample.workingSetBytes,
        handles: sample.handles,
        threads: sample.threads,
        processCount: sample.processCount,
        byClass: sample.byClass,
        processes: sample.processes,
        cdpMetrics: perfMetrics,
        telemetry,
      })
    }
    result.idle = idle
    result.garbageCollections = { attempted: garbageCollections.length, succeeded: garbageCollections.filter(Boolean).length }
    const files = readdirSync(workRoot, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(workRoot.length + 1))
    result.residualFiles = files
    result.resourceInventory = { final: rounds.at(-1), idleFinal: idle.at(-1), residualFileCount: files.length }
  } catch (error) {
    assertions.push({ name: 'scenario-completed', ok: false, detail: error instanceof Error ? error.stack : String(error) })
  } finally {
    const exitInfo = await terminateAppProcessTree({
      child,
      gracefulClose: cdp
        ? async () => {
            try { await cdp!.send('Browser.close') } catch { /* ignore */ }
            cdp!.close()
          }
        : undefined,
      exePath: appExe,
      userDataDir,
    })
    cdp?.close()
    result.exitInfo = exitInfo
    assertions.push({ name: 'zero-orphan-processes-after-exit', ok: exitInfo.leftoverPids.length === 0, detail: exitInfo })
    result.status = assertions.every(assertion => assertion.ok) ? 'passed' : 'failed'
    result.finishedAt = new Date().toISOString()
    const guarded = applyUserStateGuard({
      id: 'S6',
      title: `Cloudspire S6 ${options.label} (packaged Electron)`,
      status: result.status === 'passed' ? 'passed' as const : 'failed' as const,
      durationMs: Date.parse(String(result.finishedAt)) - Date.parse(String(result.startedAt)),
      artifactDir,
      ...(result.status === 'passed' ? {} : { error: assertions.filter(assertion => !assertion.ok).map(assertion => assertion.name).join(', ') }),
    }, sandbox, artifactDir)
    result.userStateGuard = guarded
    if (guarded.status === 'failed') result.status = 'failed'
    writeFileSync(join(artifactDir, 'S6.json'), `${JSON.stringify(result, null, 2)}\n`)
    removeDesktopSmokeTree(workRoot)
    sandbox.cleanup()
  }
  if (result.status !== 'passed') throw new Error(`S6 packaged Electron failed; see ${artifactDir}`)
}

async function run(options: Options) {
  if (options.appExe && options.scenario === 'S6') {
    await runPackagedElectronS6(options)
    return
  }
  const rootDir = process.cwd()
  const telemetryPath = join(rootDir, 'scripts', 'perf', 'browser-telemetry.js')
  const build = options.appExe ? measureBuild(options.appExe, options.commit ?? '', options.installer) : undefined
  const agentBrowser = resolveAgentBrowserExecutable()
  const viteExecutable = resolveDesktopViteExecutable(rootDir)
  if (!agentBrowser || !viteExecutable || !existsSync(telemetryPath)) throw new Error('agent-browser, desktop Vite and browser telemetry are required')
  const artifactDir = options.out
  mkdirSync(artifactDir, { recursive: true })
  const workRoot = mkdtempSync(join(tmpdir(), `cloudspire-perf-${options.scenario.toLowerCase()}-`))
  const browserProfileDir = join(workRoot, 'browser-profile')
  const sessionName = `cloudspire-${options.scenario.toLowerCase()}-${process.pid}`
  const browserEnv = buildDesktopSmokeBrowserEnv(sessionName, browserProfileDir)
  const sandbox = createQualityGateSandbox({
    label: `perf-${options.scenario.toLowerCase()}`,
    seedProviders: false,
    envOverrides: {
      CLAUDE_CLI_PATH: resolve(rootDir, 'src/server/__tests__/fixtures/mock-sdk-cli.ts'),
      MOCK_SDK_TOOL_EXECUTION_LOG: join(workRoot, 'tool-executions.jsonl'),
      MOCK_SDK_PERMISSION_REQUEST_LOG: join(workRoot, 'permission-requests.jsonl'),
      MOCK_SDK_STREAM_AUDIT: join(workRoot, 'stream-audit.jsonl'),
      MOCK_SDK_PERSIST_TRANSCRIPT: '1',
      CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1',
    },
  })
  seedDesktopUiSmokeProvider(sandbox.configDir)
  const serverPort = await getPort()
  const vitePort = await getPort()
  const base = `http://127.0.0.1:${serverPort}`
  const networkProxy = await startNetworkCutProxy(serverPort, 34113)
  const browserServerUrl = `http://127.0.0.1:${networkProxy.port}`
  const appUrl = desktopSmokeAppUrl(vitePort)
  const serverLog = join(artifactDir, 'server.log')
  const viteLog = join(artifactDir, 'vite.log')
  const browserLog = join(artifactDir, 'browser.log')
  const server = Bun.spawn(benchmarkServerCommand(serverPort, options.appExe), {
    cwd: rootDir, env: { ...sandbox.env, SERVER_PORT: String(serverPort) }, stdout: 'pipe', stderr: 'pipe',
  })
  const vite = Bun.spawn([viteExecutable, '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], {
    cwd: join(rootDir, 'desktop'), env: { ...process.env, VITE_DESKTOP_SERVER_URL: browserServerUrl }, stdout: 'pipe', stderr: 'pipe',
  })
  void pipeToFile(server.stdout, serverLog)
  void pipeToFile(server.stderr, serverLog)
  void pipeToFile(vite.stdout, viteLog)
  void pipeToFile(vite.stderr, viteLog)
  const browserStep = (args: string[], settings: { timeoutMs?: number; allowFailure?: boolean } = {}) => runLoggedCommand(agentBrowserCommand(args), {
    cwd: rootDir, env: browserEnv, logPath: browserLog, timeoutMs: settings.timeoutMs ?? 30_000,
    allowFailure: settings.allowFailure, maxLogChars: 8_000,
  })
  const activeSamplers: Array<ReturnType<typeof startProcessTreeSampler>> = []
  let samplersStopped = false
  const stopSamplers = async () => {
    if (samplersStopped) return []
    samplersStopped = true
    return Promise.all(activeSamplers.map(sampler => sampler.stop()))
  }
  const result: Record<string, unknown> = {
    schemaVersion: 1,
    scenario: options.scenario,
    build,
    runtime: build ? 'packaged-sidecar-vite-browser' : 'source-vite-browser',
    label: options.label,
    mode: options.smoke ? 'smoke-not-acceptance' : 'formal',
    startedAt: new Date().toISOString(),
    options,
    assertions: [] as Assertion[],
  }
  const assertions = result.assertions as Assertion[]
  try {
    await waitForHttp(`${base}/health`, 120_000)
    await waitForHttp(appUrl, 60_000)
    await browserStep(['open', appUrl, '--init-script', telemetryPath], { timeoutMs: 120_000 })
    const initialSnapshot = sampleWindowsOnce(rootDir)
    const browserPid = browserRoot(initialSnapshot, browserProfileDir)
    if (!browserPid) throw new Error('Could not identify the isolated browser root process')
    result.processRoots = { server: server.pid, vite: vite.pid, browser: browserPid }
    const shared: Shared = {
      options, rootDir, workRoot, browserProfileDir, base, browserStep, browserPid, serverPid: server.pid, vitePid: vite.pid, assertions, result,
      relaunchBrowser: async () => {
        await browserStep(['close'], { allowFailure: true, timeoutMs: 10_000 }).catch(() => {})
        await cleanupAgentBrowserSession(sessionName, browserLog).catch(() => {})
        await Bun.sleep(2000)
        await browserStep(['open', appUrl, '--init-script', telemetryPath], { timeoutMs: 120_000 })
        await Bun.sleep(3000)
        const snapshot = sampleWindowsOnce(rootDir)
        const nextBrowserPid = browserRoot(snapshot, browserProfileDir)
        if (!nextBrowserPid) throw new Error('Could not identify the relaunched browser root process')
        shared.browserPid = nextBrowserPid
        result.browserRoots = [...((result.browserRoots as number[] | undefined) ?? [browserPid]), nextBrowserPid]
      },
    }

    if (options.scenario === 'S5') {
      await runS5(shared, { activeSamplers, stopSamplers, networkProxy })
    } else {
      await runS6(shared)
    }
    result.status = assertions.every(assertion => assertion.ok) ? 'passed' : 'failed'
  } catch (error) {
    assertions.push({ name: 'scenario-completed', ok: false, detail: error instanceof Error ? error.stack : String(error) })
    result.status = 'failed'
    await browserStep(['screenshot', join(artifactDir, 'failure.png')], { allowFailure: true }).catch(() => {})
  } finally {
    const samples = await stopSamplers()
    if (samples.length) writeFileSync(join(artifactDir, 'process-tree-samples.json'), `${JSON.stringify(samples)}\n`)
    await browserStep(['close'], { allowFailure: true, timeoutMs: 10_000 }).catch(() => {})
    await cleanupAgentBrowserSession(sessionName, browserLog)
    cleanupBrowserProfileProcesses(browserProfileDir, browserLog)
    await Promise.all([
      stopDesktopSmokeProcess(server, 'server', serverLog),
      stopDesktopSmokeProcess(vite, 'Vite', viteLog),
    ])
    await networkProxy.close().catch(() => {})
    result.finishedAt = new Date().toISOString()
    const guarded = applyUserStateGuard({
      id: options.scenario,
      title: `Cloudspire ${options.scenario} ${options.label}`,
      status: result.status === 'passed' ? 'passed' as const : 'failed' as const,
      durationMs: Date.parse(String(result.finishedAt)) - Date.parse(String(result.startedAt)),
      artifactDir,
      ...(result.status === 'passed' ? {} : { error: assertions.filter(assertion => !assertion.ok).map(assertion => assertion.name).join(', ') }),
    }, sandbox, artifactDir)
    result.userStateGuard = guarded
    if (guarded.status === 'failed') result.status = 'failed'
    writeFileSync(join(artifactDir, `${options.scenario}.json`), `${JSON.stringify(result, null, 2)}\n`)
    removeDesktopSmokeTree(workRoot)
    sandbox.cleanup()
  }
  if (result.status !== 'passed') throw new Error(`${options.scenario} failed; see ${artifactDir}`)
}

type Shared = {
  options: Options
  rootDir: string
  workRoot: string
  browserProfileDir: string
  base: string
  browserStep: (args: string[], settings?: { timeoutMs?: number; allowFailure?: boolean }) => Promise<BrowserResult>
  browserPid: number
  serverPid: number
  vitePid: number
  assertions: Assertion[]
  result: Record<string, unknown>
  relaunchBrowser: () => Promise<void>
}

async function openTabs(shared: Shared, tabs: Array<{ sessionId: string; title: string }>, active: string) {
  const attempt = async () => {
    await shared.browserStep(['eval', bootstrapTabs(tabs, active)])
    await shared.browserStep(['reload'])
    await shared.browserStep(['wait', DESKTOP_SMOKE_COMPOSER_SELECTOR], { timeoutMs: 60_000 })
    await shared.browserStep(['wait', '2000'])
    await shared.browserStep(['wait', DESKTOP_SMOKE_COMPOSER_SELECTOR], { timeoutMs: 60_000 })
    await shared.browserStep(['wait', '--fn', `document.querySelector('[data-testid="tab-bar"] .tab-strip-item') !== null`], { timeoutMs: 30_000 })
    await shared.browserStep(['eval', `window.__cloudspirePerfTelemetry ? 'telemetry-ready' : (() => { throw new Error('telemetry missing') })()`])
  }
  try {
    await attempt()
  } catch (error) {
    // The Windows agent-browser daemon occasionally exits right after launch.
    // This preflight happens before any measured interaction, so relaunching
    // once is safe and does not discard scenario data.
    if (!Array.isArray(shared.result.preflightRelaunches)) shared.result.preflightRelaunches = []
    ;(shared.result.preflightRelaunches as string[]).push(error instanceof Error ? error.message : String(error))
    await shared.relaunchBrowser()
    await attempt()
  }
}

async function openSessionFromSidebar(shared: Shared, session: { sessionId: string; title: string }) {
  const refreshed = await shared.browserStep(['eval', `(() => { const button = [...document.querySelectorAll('button[aria-label]')].find(node => node.getAttribute('aria-label') === 'Refresh sessions'); if (!button) return 'missing'; button.click(); return 'clicked' })()`])
  if (!refreshed.stdout.includes('clicked')) throw new Error('Sidebar refresh button not found')
  await shared.browserStep(['wait', '--fn', `!!document.querySelector('[data-sidebar-session-id="${session.sessionId}"]')`], { timeoutMs: 30_000 })
  await shared.browserStep(['click', `[data-sidebar-session-id="${session.sessionId}"] button`], { timeoutMs: 30_000 })
  await shared.browserStep(['wait', DESKTOP_SMOKE_COMPOSER_SELECTOR], { timeoutMs: 60_000 })
  const active = await shared.browserStep(['eval', `[...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')].some(node => node.textContent.includes(${JSON.stringify(session.title)}))`])
  if (!active.stdout.includes('true')) throw new Error(`Sidebar did not activate ${session.title}`)
}

async function submit(shared: Shared, prompt: string) {
  await shared.browserStep(['type', DESKTOP_SMOKE_COMPOSER_SELECTOR, prompt], { timeoutMs: 30_000 })
  await shared.browserStep(['eval', `window.__cloudspirePerfTelemetry.countSubmission(); true`])
  await shared.browserStep(['click', DESKTOP_SMOKE_RUN_SELECTOR], { timeoutMs: 15_000 })
}

async function switchTab(shared: Shared, title: string) {
  const response = await shared.browserStep(['eval', `(() => { const tab=[...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')].find(node => node.textContent.includes(${JSON.stringify(title)})); if (!tab) return false; tab.click(); return true })()`])
  if (!response.stdout.includes('true')) throw new Error(`Could not switch to ${title}`)
}

async function runS5(
  shared: Shared,
  runtime: { activeSamplers: Array<ReturnType<typeof startProcessTreeSampler>>; stopSamplers: () => Promise<unknown[]>; networkProxy: NetworkCutProxy },
) {
  const { options, rootDir, workRoot, base, browserStep, assertions, result } = shared
  const { networkProxy } = runtime
  const projectA = join(workRoot, 'project-a')
  const projectB = join(workRoot, 'project-b')
  cpSync(join(rootDir, 'scripts/quality-gate/agent-flow/fixtures/workspace'), projectA, { recursive: true })
  cpSync(join(rootDir, 'scripts/quality-gate/agent-flow/fixtures/workspace'), projectB, { recursive: true })
  const titleA = `PERF S5 A ${process.pid}`
  const titleB = `PERF S5 B ${process.pid}`
  const a = await createSession(base, projectA, titleA)
  const b = await createSession(base, projectB, titleB)
  await openTabs(shared, [a, b], a.sessionId)
  // Sample all 3 root trees together in ONE same-timestamp snapshot stream (§5.1),
  // using the live post-preflight browserPid (after any relaunch).
  const rootPids = [shared.serverPid, shared.vitePid, shared.browserPid]
  result.processRoots = { server: shared.serverPid, vite: shared.vitePid, browser: shared.browserPid }
  runtime.activeSamplers.push(startProcessTreeSampler({
    rootPid: 0,
    rootPids,
    intervalMs: 1000,
    fastIntervalMs: 200,
    fastForMs: 5000,
    maxDurationMs: (options.streamSeconds + 180) * 1000,
  }))

  const { target, prompt } = buildDesktopUiSmokePrompt(projectA)
  await submit(shared, prompt)
  await browserStep(['wait', DESKTOP_UI_SMOKE_ALLOW_SELECTOR], { timeoutMs: 60_000 })
  assertions.push({ name: 'tool-waits-for-permission', ok: !existsSync(target), detail: target })
  await browserStep(['click', DESKTOP_UI_SMOKE_ALLOW_SELECTOR])
  await browserStep(['wait', '--fn', `document.body.innerText.includes('written-through-the-desktop-ui')`], { timeoutMs: 60_000 })

  const count = options.streamSeconds * 40
  const delayMs = Math.max(1, Math.floor(1000 / 40))
  const streamA = `MOCK_STREAM ${JSON.stringify({ id: 'A', chunks: count, delayMs })}`
  const streamB = `MOCK_STREAM ${JSON.stringify({ id: 'B', chunks: count, delayMs })}`
  const beforeStream = parseBrowserJson<{ mutations?: number }>(await browserStep(['eval', `window.__cloudspirePerfTelemetry.resetMutations(); window.__cloudspirePerfTelemetry.snapshot()`]))
  await submit(shared, streamA)
  await switchTab(shared, titleB)
  await submit(shared, streamB)
  await browserStep(['wait', '1500'])
  await browserStep(['eval', `window.__perfOfflineAt=performance.now(); true`])
  // Headless Chrome defers TCP-close delivery while offline, so drop the live
  // sockets while the link is up (server completes the 4000 close handshake),
  // then take browser and proxy offline before the app's reconnect backoff.
  const dropped = parseBrowserJson<{ dropped: number }>(await browserStep(['eval', `({ dropped: window.__cloudspirePerfTelemetry.dropConnections() })`]))
  let disconnected = { disconnected: false, disconnectMs: null as number | null }
  const disconnectDeadline = Date.now() + 5_000
  while (Date.now() < disconnectDeadline) {
    const probe = await browserStep(['eval', `({ disconnected: window.__cloudspirePerfTelemetry.snapshot().socketEvents.some(event => event.type === 'close' && event.at >= window.__perfOfflineAt), disconnectMs: performance.now() - window.__perfOfflineAt })`])
    disconnected = parseBrowserJson<{ disconnected: boolean; disconnectMs: number | null }>(probe)
    if (disconnected.disconnected) break
    await Bun.sleep(100)
  }
  await browserStep(['set', 'offline', 'on'])
  networkProxy.setOffline(true)
  await Bun.sleep(800)
  await browserStep(['eval', `window.__cloudspirePerfTelemetry.beginRecovery(); true`])
  await browserStep(['set', 'offline', 'off'])
  networkProxy.setOffline(false)
  await browserStep(['wait', '--fn', `window.__cloudspirePerfTelemetry.snapshot().recoveryMs !== null`], { timeoutMs: 30_000 })
  const recovered = await browserStep(['eval', `window.__cloudspirePerfTelemetry.snapshot()`])
  const recoveredValue = parseBrowserJson<{ recoveryMs?: number | null }>(recovered)
  writeFileSync(join(options.out, 'recovery.json'), `${recovered.stdout}\n${recovered.stderr}`)
  assertions.push({ name: 'disconnect-and-websocket-recovery', ok: dropped.dropped >= 2 && disconnected.disconnected && typeof recoveredValue.recoveryMs === 'number' && recoveredValue.recoveryMs >= 0, detail: { dropped, disconnected, recoveryMs: recoveredValue.recoveryMs } })

  await browserStep(['eval', `window.__perfInputEvents=[]; window.__perfInputObserver=new PerformanceObserver(list => { for (const entry of list.getEntries()) if (['pointerdown','keydown','input'].includes(entry.name)) window.__perfInputEvents.push({name:entry.name,duration:entry.duration,processingStart:entry.processingStart,startTime:entry.startTime}) }); window.__perfInputObserver.observe({type:'event',durationThreshold:16}); true`])
  const inputStarted = performance.now()
  await browserStep(['type', DESKTOP_SMOKE_COMPOSER_SELECTOR, 'draft-not-submitted'])
  const inputCommandMs = performance.now() - inputStarted
  await browserStep(['wait', '100'])
  const inputEvents = await browserStep(['eval', `window.__perfInputEvents`])
  writeFileSync(join(options.out, 'input-events.json'), `${inputEvents.stdout}\n${inputEvents.stderr}`)

  const deadline = Date.now() + (options.streamSeconds + 90) * 1000
  let historyA: Awaited<ReturnType<typeof readFullHistory>> | undefined
  let historyB: Awaited<ReturnType<typeof readFullHistory>> | undefined
  while (Date.now() < deadline) {
    historyA = await readFullHistory(base, a.sessionId)
    historyB = await readFullHistory(base, b.sessionId)
    if (assistantText(historyA).some(text => text.includes('END_A')) && assistantText(historyB).some(text => text.includes('END_B'))) break
    await Bun.sleep(500)
  }
  if (!historyA || !historyB) throw new Error('stream histories were not read')
  const textsA = assistantText(historyA)
  const textsB = assistantText(historyB)
  const finalA = textsA.find(text => text.includes('END_A'))
  const finalB = textsB.find(text => text.includes('END_B'))
  const expectedA = Array.from({ length: count }, (_, index) => `A:${String(index + 1).padStart(4, '0')} `).join('') + 'END_A'
  const expectedB = Array.from({ length: count }, (_, index) => `B:${String(index + 1).padStart(4, '0')} `).join('') + 'END_B'
  assertions.push({
    name: 'stream-content-complete-and-session-isolated',
    ok: finalA === expectedA && finalB === expectedB && !textsA.some(text => text.includes('END_B')) && !textsB.some(text => text.includes('END_A')),
    detail: {
      expectedChars: [expectedA.length, expectedB.length], actualChars: [finalA?.length, finalB?.length],
      sha256: [finalA, finalB].map(text => createHash('sha256').update(text ?? '').digest('hex')),
      historyIds: [historyA.idsDigest, historyB.idsDigest],
    },
  })
  await switchTab(shared, titleA)
  await browserStep(['wait', '--fn', `document.body.innerText.includes('END_A')`], { timeoutMs: 30_000 })
  await switchTab(shared, titleB)
  await browserStep(['wait', '--fn', `document.body.innerText.includes('END_B')`], { timeoutMs: 30_000 })
  const telemetry = await browserStep(['eval', `window.__cloudspirePerfTelemetry.snapshot()`])
  const telemetryValue = parseBrowserJson<{ submissions?: number; mutations?: number; listeners?: number; domNodes?: number }>(telemetry)
  writeFileSync(join(options.out, 'browser-telemetry.json'), `${telemetry.stdout}\n${telemetry.stderr}`)
  const samples = await runtime.stopSamplers() as TreeSample[][]
  writeFileSync(join(options.out, 'raw-process-samples.json'), `${JSON.stringify(samples)}\n`)
  const combinedSamples = samples[0] ?? []
  const combinedSummary = combinedSamples.length
    ? summarizeTreeSamples(combinedSamples, { cores: cpus().length })
    : sumSummaries([])
  result.process = {
    method: 'same-timestamp combined process-tree sampling across [server, vite, browser] (§5.1)',
    ...combinedSummary,
  }
  const toolAudit = join(workRoot, 'tool-executions.jsonl')
  const toolEvents = existsSync(toolAudit) ? readFileSync(toolAudit, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : []
  const permissionAudit = join(workRoot, 'permission-requests.jsonl')
  const permissionEvents = existsSync(permissionAudit) ? readFileSync(permissionAudit, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : []
  assertions.push({ name: 'one-approval-one-tool-execution', ok: permissionEvents.length === 1 && permissionEvents[0]?.sessionId === a.sessionId && toolEvents.length === 1 && toolEvents[0]?.sessionId === a.sessionId, detail: { permissionEvents, toolEvents } })
  const streamAudit = join(workRoot, 'stream-audit.jsonl')
  const streamEvents = existsSync(streamAudit) ? readFileSync(streamAudit, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : []
  assertions.push({ name: 'scheduled-deltas-and-terminal-tail-audited', ok: streamEvents.length === 2 && ['A', 'B'].every(id => streamEvents.some(event => event.id === id && event.scheduledDeltas === count && event.terminalTail === 1)), detail: streamEvents })
  assertions.push({ name: 'one-submission-per-turn', ok: telemetryValue.submissions === 3, detail: { expected: 3, actual: telemetryValue.submissions, note: 'tool + two long streams; the draft is never submitted' } })
  assertions.push({ name: 'private-working-set-sampling-complete', ok: runtime.activeSamplers.every(sampler => sampler.measurementIssues().length === 0) && combinedSamples.some(sample => sample.processes.some(proc => /chrome|msedge/i.test(proc.name))), detail: { issues: runtime.activeSamplers.map(sampler => sampler.measurementIssues()), browserSampled: combinedSamples.some(sample => sample.processes.some(proc => /chrome|msedge/i.test(proc.name))) } })
  result.metrics = {
    streamSeconds: options.streamSeconds,
    deltasPerStream: count,
    inputCommandMs,
    recoveryMs: recoveredValue.recoveryMs,
    process: result.process,
    domMutations: telemetryValue.mutations,
    domNodes: telemetryValue.domNodes,
    listeners: telemetryValue.listeners,
    recoveryRaw: 'recovery.json',
  }
  result.sessions = { a, b }
}

async function collectBrowserGarbage(profileDir: string): Promise<boolean> {
  const portFile = join(profileDir, 'DevToolsActivePort')
  if (!existsSync(portFile)) return false
  const [port] = readFileSync(portFile, 'utf8').split(/\r?\n/)
  if (!port || !/^\d+$/.test(port)) return false
  try {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>
    const page = targets.find(target => target.type === 'page' && target.url?.startsWith('http://') && target.webSocketDebuggerUrl)
    if (!page) return false
    return await new Promise<boolean>(resolve => {
      const socket = new WebSocket(page.webSocketDebuggerUrl!)
      let settled = false
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        try { socket.close() } catch { /* already closed */ }
        resolve(ok)
      }
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ id: 1, method: 'HeapProfiler.collectGarbage' }))
        socket.send(JSON.stringify({ id: 2, method: 'Memory.simulatePressureNotification', params: { level: 'critical' } }))
      })
      let answered = 0
      socket.addEventListener('message', event => {
        const message = JSON.parse(String(event.data)) as { id?: number }
        if (message.id === 1 || message.id === 2) {
          answered++
          if (answered >= 2) finish(true)
        }
      })
      socket.addEventListener('error', () => finish(false))
      setTimeout(() => finish(answered > 0), 4000)
    })
  } catch {
    return false
  }
}

async function runS6(shared: Shared) {
  const { options, rootDir, workRoot, base, browserStep, assertions, result } = shared
  const rounds: Array<Record<string, unknown> & { cycle: number; privateBytes: number; processCount: number; handles: number; listeners: number }> = []
  const garbageCollections: boolean[] = []
  try {
    await browserStep(['eval', `localStorage.setItem('cloudspire-locale','en'); true`])
    await browserStep(['reload'])
    await browserStep(['wait', DESKTOP_SMOKE_COMPOSER_SELECTOR], { timeoutMs: 60_000 })
    await browserStep(['wait', '2000'])
    await browserStep(['wait', DESKTOP_SMOKE_COMPOSER_SELECTOR], { timeoutMs: 60_000 })
  } catch (error) {
    if (!Array.isArray(shared.result.preflightRelaunches)) shared.result.preflightRelaunches = []
    ;(shared.result.preflightRelaunches as string[]).push(error instanceof Error ? error.message : String(error))
    await shared.relaunchBrowser()
    await browserStep(['eval', `localStorage.setItem('cloudspire-locale','en'); true`])
    await browserStep(['wait', DESKTOP_SMOKE_COMPOSER_SELECTOR], { timeoutMs: 60_000 })
  }
  // Create trackers after the preflight block so a preflight relaunch's new
  // browser PID is the root that gets sampled.
  const trackers = [shared.serverPid, shared.vitePid, shared.browserPid].map(pid => new ProcessTreeTracker(pid))
  const cyclesPath = join(options.out, 'cycles.jsonl')
  let previousMutations = parseBrowserJson<{ mutations?: number }>(await browserStep(['eval', `window.__cloudspirePerfTelemetry.snapshot()`])).mutations ?? 0
  // One persistent session is reopened and closed each cycle so retained
  // sidebar rows stay constant; any growth measured here is a real leak in the
  // open/submit/close loop rather than legitimate session-list content.
  const project = join(workRoot, 'project-soak')
  cpSync(join(rootDir, 'scripts/quality-gate/agent-flow/fixtures/workspace'), project, { recursive: true })
  const session = await createSession(base, project, `PERF S6 ${process.pid}`)
  const title = session.title
  for (let cycle = 1; cycle <= options.soakCycles; cycle++) {
    const cycleStarted = Date.now()
    await openSessionFromSidebar(shared, session)
    const prompt = `SOAK_CYCLE_${cycle}_PRESERVE_UTF8_中文_🙂`
    await submit(shared, prompt)
    await browserStep(['wait', '--fn', `document.body.innerText.includes(${JSON.stringify(`Echo: ${prompt}`)})`], { timeoutMs: 60_000 })
    const history = await readFullHistory(base, session.sessionId)
    const output = assistantText(history).find(text => text.includes(prompt))
    if (output !== `Echo: ${prompt}`) throw new Error(`cycle ${cycle} response mismatch`)
    await browserStep(['click', '[data-testid="tab-bar"] .tab-strip-item button[aria-label^="Close "]'], { timeoutMs: 30_000 })
    await browserStep(['wait', '--fn', `![...document.querySelectorAll('[data-testid="tab-bar"] .tab-strip-item')].some(node => node.textContent.includes(${JSON.stringify(title)}))`], { timeoutMs: 30_000 })
    await browserStep(['wait', '100'])
    // A full CDP GC runs before every sample so the gate measures retained
    // memory/listeners, not uncollected garbage.
    const gcOk = await collectBrowserGarbage(shared.browserProfileDir)
    garbageCollections.push(gcOk)
    const snapshot = sampleWindowsOnce(rootDir)
    const currentSamples = trackers.map(tracker => tracker.push(snapshot))
    const totals = combinedCurrent(currentSamples)
    await browserStep(['eval', `if (window.gc) window.gc(); true`])
    const telemetry = await browserStep(['eval', `window.__cloudspirePerfTelemetry.snapshot()`])
    const telemetryValue = parseBrowserJson<{ listeners?: number; connectedListeners?: number; detachedListeners?: number; mutations?: number; timeouts?: number; intervals?: number; animationFrames?: number; domNodes?: number; heapBytes?: number | null }>(telemetry)
    const totalMutations = telemetryValue.mutations ?? 0
    // A CDP GC already ran, so raw `listeners` counts retained registrations;
    // connected/detached counts are recorded for diagnosis.
    const activeListeners = telemetryValue.connectedListeners ?? telemetryValue.listeners ?? -1
    const round = {
      cycle,
      startedAt: new Date(cycleStarted).toISOString(),
      finishedAt: new Date().toISOString(),
      sessionId: session.sessionId,
      historyIdsDigest: history.idsDigest,
      responseDigest: createHash('sha256').update(output).digest('hex'),
      ...totals,
      listeners: telemetryValue.listeners ?? activeListeners,
      activeListeners,
      rawListeners: telemetryValue.listeners ?? -1,
      detachedListeners: telemetryValue.detachedListeners ?? -1,
      cycleMutations: Math.max(0, totalMutations - previousMutations),
      domNodes: telemetryValue.domNodes ?? null,
      timeouts: telemetryValue.timeouts ?? -1,
      intervals: telemetryValue.intervals ?? -1,
      animationFrames: telemetryValue.animationFrames ?? -1,
      jsHeapBytes: telemetryValue.heapBytes ?? null,
      telemetry: telemetryValue,
      durationMs: Date.now() - cycleStarted,
    }
    previousMutations = totalMutations
    rounds.push(round)
    appendFileSync(cyclesPath, `${JSON.stringify(round)}\n`)
    const waitMs = Math.max(0, cycleStarted + options.cycleSeconds * 1000 - Date.now())
    if (waitMs) await Bun.sleep(waitMs)
  }
  assertions.push({ name: 's6-garbage-collection-before-sampling', ok: garbageCollections.slice(0, options.soakCycles).length === options.soakCycles && garbageCollections.slice(0, options.soakCycles).every(Boolean), detail: { cycles: garbageCollections.slice(0, options.soakCycles).filter(Boolean).length, total: options.soakCycles } })
  result.cycles = rounds
  const evaluation = options.smoke ? { skippedForSmoke: true } : evaluateSoak(rounds as Array<{ cycle: number; privateBytes: number; processCount: number; handles: number; listeners: number }>)
  result.soakGate = evaluation
  assertions.push({ name: 'all-cycles-complete-in-order', ok: rounds.length === options.soakCycles && rounds.every((round, index) => round.cycle === index + 1 && round.listeners >= 0), detail: { rounds: rounds.length } })
  if (!options.smoke) {
    const gate = evaluation as ReturnType<typeof evaluateSoak>
    assertions.push({ name: 'G6-memory', ok: gate.memoryWithinGate, detail: gate })
    assertions.push({ name: 'G6-no-sustained-resource-accumulation', ok: !gate.sustainedProcessGrowth && !gate.sustainedHandleGrowth && !gate.sustainedListenerGrowth, detail: gate })
  }
  const idle: Array<Record<string, unknown>> = []
  for (let minute = 1; minute <= options.idleMinutes; minute++) {
    await Bun.sleep(options.smoke ? 1000 : 60_000)
    garbageCollections.push(await collectBrowserGarbage(shared.browserProfileDir))
    const snapshot = sampleWindowsOnce(rootDir)
    const totals = combinedCurrent(trackers.map(tracker => tracker.push(snapshot)))
    const telemetry = await browserStep(['eval', `window.__cloudspirePerfTelemetry.snapshot()`])
    idle.push({ minute, at: new Date().toISOString(), ...totals, telemetry: telemetry.stdout })
  }
  result.idle = idle
  result.garbageCollections = { attempted: garbageCollections.length, succeeded: garbageCollections.filter(Boolean).length }
  const files = readdirSync(workRoot, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(workRoot.length + 1))
  result.residualFiles = files
  result.resourceInventory = { final: rounds.at(-1), idleFinal: idle.at(-1), residualFileCount: files.length }
}

if (import.meta.main) {
  try {
    const options = parseStressArgs(process.argv.slice(2))
    await run(options)
  } catch (error) {
    console.error(error instanceof Error ? error.stack : String(error))
    process.exitCode = 1
  }
}
