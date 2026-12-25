/**
 * Offline performance benchmark entry (W0).
 *
 * Runs a fixed set of scenarios against the baseline and candidate checkouts
 * with the same synthetic inputs, seed, rounds and external process sampling,
 * then writes a machine-readable run report plus standalone Markdown summary.
 *
 *   bun run scripts/perf/offline-benchmark.ts --label baseline --out artifacts/perf/<sha>/baseline
 *
 * Scenarios:
 *   index         local-index session-list benchmark (10k sessions)
 *   session-open  server session-open requests over a fixed 10k transcript
 *   S0            packaged/installed app launch to window + health + input
 *   S1            packaged/installed app idle sampling (normal then minimized)
 */
import { measureBuild, type PackagedBuild } from './packaged-build'
import { seedDesktopUiSmokeProvider } from '../quality-gate/desktop-smoke/deterministic'
import { DESKTOP_SMOKE_RUN_SELECTOR } from '../quality-gate/desktop-smoke/execute'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir, totalmem, release } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../pr/test-environment.js'
import { createQualityGateSandbox } from '../quality-gate/sandbox.js'
import { createServer } from 'node:net'
import { WebSocket } from 'ws'
import { median, startProcessTreeSampler, summarizeTreeSamples, type TreeSummary } from './process-tree-sampler.js'
import {
  checkWindowIconic,
  minimizeWindowForPid,
  terminateAppProcessTree,
  type MinimizeResult,
  type TerminateTreeResult,
} from './windows-process-control.js'

export const BENCHMARK_NAME = 'cloudspire-offline-benchmark'
export const BENCHMARK_SCHEMA_VERSION = 1

export type MetricDirection = 'lower' | 'higher'
export type Metric = {
  value: number | null
  unit: string
  direction: MetricDirection
  samples: number[]
  note?: string
}
export type Assertion = { name: string; ok: boolean; detail?: unknown }

export type ScenarioResult = {
  status: 'passed' | 'failed' | 'unmeasured'
  reason?: string
  assertions: Assertion[]
  metrics: Record<string, Metric>
  requiredProcessClasses?: string[]
  process?: TreeSummary
  extra?: Record<string, unknown>
}

export type BenchmarkRunReport = {
  schemaVersion: number
  benchmark: string
  label: string
  commit: string
  build?: PackagedBuild
  commitSubject?: string
  startedAt: string
  finishedAt: string
  environment: Record<string, unknown>
  options: { cold?: boolean; warmCache?: boolean; seed: number; rounds: number; warmup: number; scenarios: string[]; fixture: string }
  fixtures: Record<string, { path: string; sha256: string; records: number; bytes: number; manifest?: string }>
  scenarios: Record<string, ScenarioResult>
  assertions: Array<Assertion & { scenario: string }>
}

export type OfflineBenchmarkOptions = {
  label: string
  commit?: string
  out: string
  seed: number
  rounds: number
  warmup: number
  scenarios: string[]
  fixture: string
  fixture100k: string
  installDir?: string
  warmCache?: boolean
  installer?: string
  appExe?: string
  idleSeconds: number
  minimizedSeconds: number
  json?: boolean
}

export function parseOfflineBenchmarkArgs(argv: string[]): OfflineBenchmarkOptions {
  const options: OfflineBenchmarkOptions = {
    label: 'run',
    out: '',
    seed: 96,
    rounds: 5,
    warmup: 1,
    scenarios: ['S2-index', 'S2-session-open'],
    fixture: resolve('artifacts/perf/fixtures/history-10000.jsonl'),
    fixture100k: resolve('artifacts/perf/fixtures/history-100000.jsonl'),
    idleSeconds: 600,
    minimizedSeconds: 300,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    const value = argv[index + 1]
    const int = (name: string) => {
      const parsed = Number(value)
      if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative integer`)
      index++
      return parsed
    }
    if (arg === '--label') { options.label = value ?? ''; index++ }
    else if (arg === '--commit') { options.commit = value; index++ }
    else if (arg === '--out') { options.out = resolve(value ?? ''); index++ }
    else if (arg === '--seed') { options.seed = int('--seed') }
    else if (arg === '--rounds') { options.rounds = int('--rounds') }
    else if (arg === '--warmup') { options.warmup = int('--warmup') }
    else if (arg === '--scenarios') {
      const aliases: Record<string, string> = { index: 'S2-index', 'session-open': 'S2-session-open', 'turn-checkpoints': 'S3-turn-checkpoints' }
      options.scenarios = (value ?? '').split(',').map(item => item.trim()).filter(Boolean).map(item => aliases[item] ?? item)
      index++
    }
    else if (arg === '--fixture') { options.fixture = resolve(value ?? ''); index++ }
    else if (arg === '--fixture-100k') { options.fixture100k = resolve(value ?? ''); index++ }
    else if (arg === '--install-dir') { options.installDir = resolve(value ?? ''); index++ }
    else if (arg === '--warm-cache') options.warmCache = true
    else if (arg === '--installer') { options.installer = resolve(value ?? ''); index++ }
    else if (arg === '--app-exe') { options.appExe = resolve(value ?? ''); index++ }
    else if (arg === '--idle-seconds') { options.idleSeconds = int('--idle-seconds') }
    else if (arg === '--minimized-seconds') { options.minimizedSeconds = int('--minimized-seconds') }
    else if (arg === '--json') { options.json = true }
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (!argv.includes('--rounds') && options.scenarios.includes('S0')) options.rounds = 10
  if (!options.out) throw new Error('--out is required')
  if (!Number.isSafeInteger(options.seed)) throw new Error('--seed must be an integer')
  if (options.rounds < 1) throw new Error('--rounds must be >= 1')
  if (options.scenarios.length === 0) throw new Error('--scenarios must not be empty')
  return options
}

export function medianMetric(samples: number[], unit: string, direction: MetricDirection): Metric {
  return { value: samples.length ? median(samples) : null, unit, direction, samples }
}

export function gitInfo(cwd = process.cwd()): { sha: string; subject: string } {
  const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).stdout?.trim() ?? ''
  const subject = spawnSync('git', ['log', '-1', '--pretty=%s'], { cwd, encoding: 'utf8' }).stdout?.trim() ?? ''
  return { sha, subject }
}

export function collectEnvironment(): Record<string, unknown> {
  const cpuList = cpus()
  let powerPlan: string | undefined
  if (process.platform === 'win32') {
    const result = spawnSync('powercfg', ['/getactivescheme'], { encoding: 'utf8' })
    if (result.status === 0) powerPlan = result.stdout.trim()
  }
  return {
    platform: process.platform,
    arch: process.arch,
    osRelease: release(),
    cpuModel: cpuList[0]?.model ?? 'unknown',
    logicalCores: cpuList.length,
    totalMemoryBytes: totalmem(),
    bun: typeof Bun !== 'undefined' ? Bun.version : undefined,
    node: process.version,
    powerPlan: powerPlan ?? 'unmeasured',
    sampledAt: new Date().toISOString(),
  }
}

function runCommand(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}) {
  const started = Date.now()
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? process.cwd(),
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 30 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', durationMs: Date.now() - started }
}

function writeRawSamples(path: string, samples: unknown[]) {
  const stream = createWriteStream(path)
  for (const sample of samples) stream.write(`${JSON.stringify(sample)}\n`)
  stream.end()
}

// ---------------------------------------------------------------------------
// index scenario
// ---------------------------------------------------------------------------

function runIndexScenario(options: OfflineBenchmarkOptions): ScenarioResult {
  const args = [
    'run',
    'scripts/perf/local-index-benchmark.ts',
    '--sessions',
    '10000',
    '--runs',
    String(options.rounds),
    '--warmup-runs',
    String(options.warmup),
    '--seed',
    '096',
    '--mode',
    'file',
    '--scenario',
    'baseline',
  ]
  const sandboxHome = mkdtempSync(join(tmpdir(), 'cloudspire-perf-index-'))
  const child = spawn('bun', args, { env: createSandboxedTestEnvironment(sandboxHome), stdio: ['ignore', 'pipe', 'pipe'] })
  const sampler = startProcessTreeSampler({ rootPid: child.pid!, intervalMs: 1000, fastIntervalMs: 500, fastForMs: 3000 })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  return new Promise<ScenarioResult>(resolvePromise => {
    const timeout = setTimeout(() => child.kill(), 30 * 60_000)
    child.once('exit', async code => {
      clearTimeout(timeout)
      const samples = await sampler.stop()
      const processSummary = samples.length ? summarizeTreeSamples(samples) : undefined
      const assertions: Assertion[] = []
      let report: Record<string, unknown> | undefined
      let parseError: string | undefined
      try {
        const lines = stdout.trim().split('\n').filter(Boolean)
        report = JSON.parse(lines[lines.length - 1] ?? '') as Record<string, unknown>
      } catch (error) {
        parseError = String(error)
      }
      const validation = report?.validation as Record<string, unknown> | undefined
      const fixture = report?.fixture as { seed?: number } | undefined
      assertions.push({ name: 'deterministic-seed-096', ok: fixture?.seed === 96, detail: fixture ?? null })
      assertions.push({ name: 'private-working-set-sampling-complete', ok: process.platform !== 'win32' || sampler.measurementIssues().length === 0, detail: sampler.measurementIssues() })
      assertions.push({ name: 'exit-code-zero', ok: code === 0, detail: { code, stderr: stderr.slice(-2000) } })
      assertions.push({ name: 'report-parsed', ok: Boolean(report), detail: parseError })
      assertions.push({
        name: 'corpus-validated',
        ok: Boolean(validation && validation.actualSessions === 10000 && validation.orderMatches === true && validation.summariesMatch === true),
        detail: validation ?? null,
      })
      const durationMs = report?.measurement as { durationMs?: { median?: number; p95?: number; max?: number } } | undefined
      const metrics: Record<string, Metric> = {}
      if (durationMs?.durationMs?.median !== undefined) {
        metrics['listMedianMs'] = { value: durationMs.durationMs.median, unit: 'ms', direction: 'lower', samples: [durationMs.durationMs.median] }
        metrics['listP95Ms'] = { value: durationMs.durationMs.p95 ?? null, unit: 'ms', direction: 'lower', samples: durationMs.durationMs.p95 !== undefined ? [durationMs.durationMs.p95] : [] }
        metrics['listMaxMs'] = { value: durationMs.durationMs.max ?? null, unit: 'ms', direction: 'lower', samples: durationMs.durationMs.max !== undefined ? [durationMs.durationMs.max] : [] }
      }
      if (processSummary) {
        metrics['peakPrivateBytes'] = { value: processSummary.peakPrivateBytes, unit: 'bytes', direction: 'lower', samples: [processSummary.peakPrivateBytes] }
        metrics['peakWorkingSetBytes'] = { value: processSummary.peakWorkingSetBytes, unit: 'bytes', direction: 'lower', samples: [processSummary.peakWorkingSetBytes] }
      }
      resolvePromise({
        status: assertions.every(item => item.ok) ? 'passed' : 'failed',
        assertions,
        metrics,
        requiredProcessClasses: ['cli'],
        ...(processSummary ? { process: processSummary } : {}),
        extra: { report, samples: samples.length },
      })
      removeTestSandbox(sandboxHome, 'offline-index')
    })
  })
}

// ---------------------------------------------------------------------------
// session-open scenario

function runSessionOpenScenario(options: OfflineBenchmarkOptions, fixturePath: string, jsonPath: string, withCheckpoints = false): Promise<ScenarioResult> {
  if (!existsSync(fixturePath)) {
    return Promise.resolve({
      status: 'failed',
      reason: `fixture missing: ${fixturePath}`,
      assertions: [{ name: 'fixture-exists', ok: false, detail: fixturePath }],
      metrics: {},
    })
  }
  const args = [
    'run',
    'scripts/perf/session-open-benchmark.ts',
    '--transcript',
    fixturePath,
    '--rounds',
    String(options.rounds),
    '--warmup',
    String(options.warmup),
    ...(withCheckpoints ? ['--checkpoints'] : []),
    '--sidebar',
    '--json',
    jsonPath,
  ]
  const child = spawn('bun', args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const sampler = startProcessTreeSampler({ rootPid: child.pid!, intervalMs: 1000, fastIntervalMs: 500, fastForMs: 5000 })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  return new Promise<ScenarioResult>(resolvePromise => {
    const timeout = setTimeout(() => child.kill(), 30 * 60_000)
    child.once('exit', async code => {
      clearTimeout(timeout)
      const samples = await sampler.stop()
      const processSummary = samples.length ? summarizeTreeSamples(samples) : undefined
      const assertions: Assertion[] = []
      let report: Record<string, unknown> | undefined
      try {
        report = JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<string, unknown>
      } catch (error) {
        assertions.push({ name: 'json-report-parsed', ok: false, detail: String(error) })
      }
      assertions.push({ name: 'exit-code-zero', ok: code === 0, detail: { code, stderr: stderr.slice(-2000), stdoutTail: stdout.slice(-1500) } })
      assertions.push({ name: 'private-working-set-sampling-complete', ok: process.platform !== 'win32' || sampler.measurementIssues().length === 0, detail: sampler.measurementIssues() })
      const reportAssertions = (report?.assertions as Assertion[] | undefined) ?? []
      for (const item of reportAssertions) assertions.push(item)
      const metrics: Record<string, Metric> = {}
      const summary = report?.summary as {
        wallMs?: { median?: number }
        requests?: Record<string, { medianMs?: number; maxMs?: number; samples?: number }>
      } | undefined
      if (summary?.wallMs?.median !== undefined) {
        metrics['openWallMedianMs'] = { value: summary.wallMs.median, unit: 'ms', direction: 'lower', samples: [summary.wallMs.median] }
      }
      for (const [name, entry] of Object.entries(summary?.requests ?? {})) {
        if (entry.medianMs !== undefined) {
          metrics[`request:${name}:medianMs`] = { value: entry.medianMs, unit: 'ms', direction: 'lower', samples: [entry.medianMs], note: `max=${entry.maxMs}ms samples=${entry.samples}` }
          metrics[`request:${name}:maxMs`] = { value: entry.maxMs ?? null, unit: 'ms', direction: 'lower', samples: entry.maxMs !== undefined ? [entry.maxMs] : [] }
        }
      }
      if (processSummary) {
        metrics['peakPrivateBytes'] = { value: processSummary.peakPrivateBytes, unit: 'bytes', direction: 'lower', samples: [processSummary.peakPrivateBytes] }
        metrics['peakWorkingSetBytes'] = { value: processSummary.peakWorkingSetBytes, unit: 'bytes', direction: 'lower', samples: [processSummary.peakWorkingSetBytes] }
      }
      if (!report && code !== 0 && assertions.length === 0) assertions.push({ name: 'report', ok: false, detail: stderr.slice(-2000) })
      resolvePromise({
        status: assertions.length > 0 && code === 0 && assertions.every(item => item.ok) ? 'passed' : 'failed',
        assertions,
        metrics,
        requiredProcessClasses: ['cli'],
        ...(processSummary ? { process: processSummary } : {}),
        extra: { samples: samples.length, reportPath: jsonPath },
      })
    })
  })
}

// ---------------------------------------------------------------------------
// App scenarios (S0 launch, S1 idle)
// ---------------------------------------------------------------------------

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolvePort(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

function resolveAppExecutable(options: OfflineBenchmarkOptions): string | undefined {
  if (options.appExe && existsSync(options.appExe)) return options.appExe
  if (!options.installDir) return undefined
  for (const candidate of ['cloudspire.exe', 'Cloudspire.exe']) {
    const full = join(options.installDir, candidate)
    if (existsSync(full)) return full
  }
  return undefined
}

function createAppSandboxEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const configDir = join(home, '.claude')
  const appData = join(home, 'AppData', 'Roaming')
  const localAppData = join(home, 'AppData', 'Local')
  mkdirSync(configDir, { recursive: true })
  mkdirSync(appData, { recursive: true })
  mkdirSync(localAppData, { recursive: true })
  env.HOME = home
  env.USERPROFILE = home
  env.CLAUDE_CONFIG_DIR = configDir
  env.APPDATA = appData
  env.LOCALAPPDATA = localAppData
  env.XDG_CONFIG_HOME = join(home, '.config')
  env.TEMP = join(home, 'Temp')
  env.TMP = join(home, 'Temp')
  mkdirSync(env.TEMP, { recursive: true })
  env.ELECTRON_ENABLE_LOGGING = '0'
  env.CLOUDSPIRE_DISABLE_UPDATE_CHECK = '1'
  env.DISABLE_TELEMETRY = '1'
  env.DISABLE_ERROR_REPORTING = '1'
  env.DISABLE_AUTOUPDATER = '1'
  env.CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV = '1'
  return env
}

type CdpClient = {
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
  evaluate(expression: string): Promise<unknown>
  close(): void
}

async function connectCdp(debugPort: number, timeoutMs: number): Promise<{ client: CdpClient; targetId: string; readyAt: number }> {
  const deadline = Date.now() + timeoutMs
  let target: { id: string; webSocketDebuggerUrl?: string; type?: string; url?: string } | undefined
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1500) })
      const list = (await response.json()) as Array<{ id: string; webSocketDebuggerUrl?: string; type?: string; url?: string }>
      target = list.find(item => item.type === 'page' && item.webSocketDebuggerUrl)
      if (target) break
    } catch {
      // Not listening yet.
    }
    await new Promise(done => setTimeout(done, 100))
  }
  if (!target?.webSocketDebuggerUrl) throw new Error('CDP target did not become available')
  const readyAt = Date.now()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.once('open', () => resolveOpen())
    socket.once('error', error => rejectOpen(error))
  })
  let nextId = 1
  const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>()
  socket.on('message', raw => {
    const message = JSON.parse(String(raw)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string; data?: string } }
    if (message.id === undefined) return
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(`${message.error.message ?? 'CDP error'} ${message.error.data ?? ''}`))
    else waiter.resolve(message.result ?? {})
  })
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolveSend, rejectSend) => {
      const id = nextId++
      pending.set(id, { resolve: resolveSend, reject: rejectSend })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression: string) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(`CDP evaluate failed: ${JSON.stringify(result.exceptionDetails)}`)
    return (result.result as { value?: unknown } | undefined)?.value
  }
  return {
    client: {
      send,
      evaluate,
      close: () => { try { socket.close() } catch { /* ignore */ } },
    },
    targetId: target.id,
    readyAt,
  }
}

const COMPOSER_READY_EXPRESSION = `(() => {
  const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]'));
  const el = candidates.find(node => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return rect.width > 40 && rect.height > 12 && style.visibility !== 'hidden' && style.display !== 'none' && !node.disabled && !node.readOnly;
  });
  if (!el) return { ready: false, count: candidates.length };
  window.__cloudspirePerfComposer = el;
  el.focus();
  return { ready: true, count: candidates.length, tag: el.tagName };
})()`

const COMPOSER_TYPE_EXPRESSION = `(() => {
  const el = window.__cloudspirePerfComposer;
  if (!el) return { accepted: false, reason: 'missing' };
  if ('value' in el) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (setter) setter.call(el, 'perf-input-check'); else el.value = 'perf-input-check';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return { accepted: el.value === 'perf-input-check', value: el.value };
  }
  el.textContent = 'perf-input-check';
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'perf-input-check' }));
  return { accepted: (el.textContent || '').includes('perf-input-check'), value: el.textContent };
})()`

type LaunchRoundResult = {
  readyMs: number
  firstReplyMs?: number
  windowVisibleMs: number
  inputReadyMs: number
  healthMs: number | null
  inputAccepted: boolean
  debugPort: number
  serverPort: number | null
  errors: string[]
}

export function launchReadyMs(windowVisibleMs: number, inputReadyMs: number, healthMs: number | null): number {
  const milestones = [windowVisibleMs, inputReadyMs, healthMs]
  return milestones.every(value => typeof value === 'number' && Number.isFinite(value))
    ? Math.max(windowVisibleMs, inputReadyMs, healthMs!)
    : Number.POSITIVE_INFINITY
}

async function launchAppOnce(
  executable: string,
  sandboxHome: string,
  mode: 'launch' | 'idle',
  idleSeconds: number,
  minimizedSeconds: number,
  rawPath: string,
): Promise<{
  launch: LaunchRoundResult
  processSummary?: TreeSummary
  normalSummary?: TreeSummary
  minimizedSummary?: TreeSummary
  minimize?: MinimizeResult & { isIconicAtEnd?: boolean }
  exitInfo?: TerminateTreeResult
  sampleCount: number
  measurementIssues: string[]
}> {
  const env = createAppSandboxEnv(sandboxHome)
  if (mode === 'launch') {
    seedDesktopUiSmokeProvider(env.CLAUDE_CONFIG_DIR!)
    env.CLAUDE_CLI_PATH = resolve('src/server/__tests__/fixtures/mock-sdk-cli.ts')
    env.MOCK_SDK_PERSIST_TRANSCRIPT = '1'
  }
  const userDataDir = join(sandboxHome, 'userData')
  mkdirSync(userDataDir, { recursive: true })
  const debugPort = await freePort()
  const startedAt = Date.now()
  const child = spawn(executable, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${userDataDir}`, '--no-sandbox'], {
    cwd: sandboxHome,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const errors: string[] = []
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', chunk => { stdout += String(chunk).slice(0, 4096) })
  child.stderr?.on('data', chunk => { stderr += String(chunk).slice(0, 4096) })
  child.once('error', error => errors.push(`spawn: ${String(error)}`))
  const sampler = startProcessTreeSampler({
    rootPid: child.pid ?? 0,
    intervalMs: 1000,
    fastIntervalMs: 200,
    fastForMs: 10_000,
    maxDurationMs: mode === 'idle' ? (idleSeconds + minimizedSeconds + 60) * 1000 : 120_000,
  })
  let cdps: Awaited<ReturnType<typeof connectCdp>> | undefined
  try {
    const windowVisibleMs = await (async () => {
      try {
        cdps = await connectCdp(debugPort, 90_000)
        return cdps.readyAt - startedAt
      } catch (error) {
        errors.push(`cdp: ${String(error)}`)
        return Number.POSITIVE_INFINITY
      }
    })()
    let inputReadyMs = Number.POSITIVE_INFINITY
    let inputAccepted = false
    if (cdps) {
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        try {
          const probe = (await cdps.client.evaluate(COMPOSER_READY_EXPRESSION)) as { ready?: boolean } | undefined
          if (probe?.ready) {
            inputReadyMs = Date.now() - startedAt
            await new Promise(done => setTimeout(done, 150))
            const typed = (await cdps.client.evaluate(COMPOSER_TYPE_EXPRESSION)) as { accepted?: boolean } | undefined
            inputAccepted = typed?.accepted === true
            break
          }
        } catch {
          // Page still settling.
        }
        await new Promise(done => setTimeout(done, 150))
      }
    }
    // Find the sidecar server port from observed process command lines.
    let serverPort: number | null = null
    for (let attempt = 0; attempt < 100; attempt++) {
      for (const sample of sampler.current()) {
        for (const process of sample.processes) {
          // process list in TreeSample omits cmd; fall back to raw snapshots.
        }
      }
      for (const snapshot of sampler.rawSnapshots()) {
        for (const process of snapshot.processes) {
          if (process.cmd && /claude-sidecar/i.test(process.cmd) && /\bserver\b/i.test(process.cmd)) {
            const match = process.cmd.match(/--port\s+(\d+)/)
            if (match) serverPort = Number(match[1])
          }
        }
      }
      if (serverPort) break
      await new Promise(done => setTimeout(done, 150))
    }
    let healthMs: number | null = null
    if (serverPort) {
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        try {
          const response = await fetch(`http://127.0.0.1:${serverPort}/health`, { signal: AbortSignal.timeout(2000) })
          if (response.ok) {
            healthMs = Date.now() - startedAt
            break
          }
        } catch {
          // Sidecar still booting.
        }
        await new Promise(done => setTimeout(done, 150))
      }
    } else {
      errors.push('server port not observed in sidecar command line')
    }
    if (healthMs === null) errors.push('sidecar /health did not return a successful response')
    let firstReplyMs: number | undefined
    let normalSummary: TreeSummary | undefined
    let minimizedSummary: TreeSummary | undefined
    let minimizeResult: (MinimizeResult & { isIconicAtEnd?: boolean }) | undefined
    if (mode === 'idle' && cdps) {
      // Wait for the normal-window idle window, then minimize via Win32 and verify IsIconic.
      await new Promise(done => setTimeout(done, idleSeconds * 1000))
      const normalSamples = sampler.current()
      const normalSteadySec = Math.min(180, idleSeconds)
      normalSummary = summarizeTreeSamples(normalSamples, {
        steadyWindowSeconds: normalSteadySec,
        steadySkipInitialSeconds: Math.max(0, idleSeconds - normalSteadySec),
        cpuSteadyWindowOnly: true,
        cores: cpus().length,
      })
      const winMin = minimizeWindowForPid(child.pid ?? 0, 10_000)
      minimizeResult = { ...winMin }
      if (!winMin.ok) {
        errors.push(`minimize: ${winMin.error ?? 'IsIconic returned false'}`)
      }
      const beforeMinimized = sampler.current().length
      await new Promise(done => setTimeout(done, minimizedSeconds * 1000))
      if (winMin.hwnd > 0) {
        minimizeResult.isIconicAtEnd = checkWindowIconic(winMin.hwnd)
        if (!minimizeResult.isIconicAtEnd) {
          errors.push('minimize: window was no longer iconic at end of minimized window')
        }
      }
      const minimizedSamples = sampler.current().slice(beforeMinimized)
      if (minimizedSamples.length) {
        const minSteadySec = Math.min(180, minimizedSeconds)
        minimizedSummary = summarizeTreeSamples(minimizedSamples, {
          steadyWindowSeconds: minSteadySec,
          steadySkipInitialSeconds: Math.max(0, minimizedSeconds - minSteadySec),
          cpuSteadyWindowOnly: true,
          cores: cpus().length,
        })
      }
    } else if (mode === 'launch' && cdps && inputAccepted && healthMs !== null) {
      // Use the editor's input path and a unique echo, even on a reused profile.
      const prompt = 'S0_FIRST_' + startedAt
      const client = cdps.client
      await client.evaluate(`window.__cloudspirePerfComposer.focus(); document.execCommand('selectAll', false)`)
      await client.send('Input.insertText', { text: prompt })
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const sentAt = performance.now()
        const sent = await client.evaluate(`(() => {
          const button = document.querySelector('${DESKTOP_SMOKE_RUN_SELECTOR}');
          if (!button || button.disabled) return false;
          button.click();
          return true;
        })()`)
        if (sent) {
          while (Date.now() < deadline) {
            if (await client.evaluate(`document.body.innerText.includes('Echo: ${prompt}')`)) {
              firstReplyMs = performance.now() - sentAt
              break
            }
            await Bun.sleep(10)
          }
          break
        }
        await Bun.sleep(25)
      }
    }
    const samples = await sampler.stop()
    writeRawSamples(rawPath, samples)
    const processSummary = samples.length ? summarizeTreeSamples(samples, { steadyWindowSeconds: mode === 'launch' ? 5 : undefined, cores: cpus().length }) : undefined
    const exitInfo = await terminateAppProcessTree({
      child,
      gracefulClose: cdps
        ? async () => {
            try { await cdps!.client.send('Browser.close') } catch { /* ignore */ }
            cdps!.client.close()
            cdps = undefined
          }
        : undefined,
      exePath: executable,
      userDataDir,
    })
    return {
      launch: {
        firstReplyMs,
        readyMs: launchReadyMs(windowVisibleMs, inputReadyMs, healthMs),
        windowVisibleMs,
        inputReadyMs,
        healthMs,
        inputAccepted,
        debugPort,
        serverPort,
        errors: [...errors, ...(stdout || stderr ? [stderr.slice(-1000), stdout.slice(-1000)].filter(Boolean) : [])],
      },
      processSummary,
      normalSummary,
      minimizedSummary,
      minimize: minimizeResult,
      exitInfo,
      sampleCount: samples.length,
      measurementIssues: sampler.measurementIssues(),
    }
  } finally {
    if (cdps) cdps.client.close()
    if (child.exitCode === null && child.signalCode === null) {
      await terminateAppProcessTree({ child, exePath: executable, userDataDir })
    }
  }
}

async function runS0Scenario(options: OfflineBenchmarkOptions, rawDir: string): Promise<ScenarioResult> {
  const executable = resolveAppExecutable(options)
  if (!executable) {
    return {
      status: 'failed',
      reason: 'install dir does not contain cloudspire.exe (pass --install-dir or --app-exe)',
      assertions: [{ name: 'install-dir-has-executable', ok: false, detail: options.installDir ?? null }],
      metrics: {},
    }
  }
  const sandboxHome = mkdtempSync(join(tmpdir(), 'cloudspire-perf-s0-'))
  const readySamples: number[] = []
  const perRound: Array<Record<string, unknown>> = []
  const assertions: Assertion[] = []
  try {
    for (let round = 1; round <= options.rounds + options.warmup; round++) {
      const roundsDir = join(sandboxHome, options.warmCache ? 'warm' : `round-${round}`)
      mkdirSync(roundsDir, { recursive: true })
      const rawFile = join(rawDir, `S0-round-${round}.jsonl`)
      const result = await launchAppOnce(executable, roundsDir, 'launch', 0, 0, rawFile)
      const isWarmup = round <= options.warmup
      perRound.push({
        round,
        phase: isWarmup ? 'warmup' : 'measured',
        launchLabel: round === 1 ? 'process-restart-first-launch' : 'process-restart-warm-disk',
        ...result.launch,
        process: result.processSummary,
        exitInfo: result.exitInfo,
        samples: result.sampleCount,
        measurementIssues: result.measurementIssues,
      })
      if (!isWarmup) readySamples.push(result.launch.readyMs)
    }
    const measured = perRound.filter(entry => entry.phase === 'measured') as Array<Record<string, unknown>>
    assertions.push({
      name: 'private-working-set-sampling-complete',
      ok: measured.length > 0 && measured.every(entry => Array.isArray(entry.measurementIssues) && entry.measurementIssues.length === 0),
      detail: measured.map(entry => ({ round: entry.round, issues: entry.measurementIssues })),
    })
    assertions.push({
      name: 'window-visible-and-input-ready',
      ok: measured.length > 0 && measured.every(entry => Number.isFinite(entry.windowVisibleMs) && Number.isFinite(entry.inputReadyMs)),
      detail: measured.map(entry => ({ round: entry.round, windowVisibleMs: entry.windowVisibleMs, inputReadyMs: entry.inputReadyMs })),
    })
    assertions.push({
      name: 'health-succeeded',
      ok: measured.length > 0 && measured.every(entry => Number.isFinite(entry.healthMs)),
      detail: measured.map(entry => ({ round: entry.round, healthMs: entry.healthMs })),
    })
    assertions.push({
      name: 'window-input-health-ready',
      ok: measured.length > 0 && measured.every(entry => typeof entry.readyMs === 'number' && Number.isFinite(entry.readyMs)),
      detail: measured.map(entry => ({ round: entry.round, readyMs: entry.readyMs, windowVisibleMs: entry.windowVisibleMs, inputReadyMs: entry.inputReadyMs, healthMs: entry.healthMs })),
    })
    assertions.push({
      name: 'composer-accepts-input',
      ok: measured.length > 0 && measured.every(entry => entry.inputAccepted === true),
      detail: measured.map(entry => ({ round: entry.round, inputAccepted: entry.inputAccepted })),
    })
    assertions.push({
      name: 'zero-orphan-processes-after-exit',
      ok: measured.length > 0 && measured.every(entry => {
        const info = entry.exitInfo as TerminateTreeResult | undefined
        return !info || info.leftoverPids.length === 0
      }),
      detail: measured.map(entry => ({ round: entry.round, exitInfo: entry.exitInfo })),
    })
    const firstReplies = measured.map(entry => entry.firstReplyMs).filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms))
    assertions.push({ name: 'mock-first-reply-visible', ok: firstReplies.length === measured.length })
    const measuredProcesses = measured
      .map(entry => entry.process as TreeSummary | undefined)
      .filter((item): item is TreeSummary => Boolean(item))
    const lastProcess = measuredProcesses[measuredProcesses.length - 1]
    const metrics: Record<string, Metric> = {
      firstReplyMs: medianMetric(firstReplies, 'ms', 'lower'),
      readyMedianMs: medianMetric(readySamples, 'ms', 'lower'),
      readyMaxMs: { value: readySamples.length ? Math.max(...readySamples) : null, unit: 'ms', direction: 'lower', samples: readySamples },
    }
    if (measuredProcesses.length > 0) {
      const peakPrivateSamples = measuredProcesses.map(item => item.peakPrivateBytes)
      const peakWorkingSetSamples = measuredProcesses.map(item => item.peakWorkingSetBytes)
      const processCountSamples = measuredProcesses.map(item => item.processCountMax)
      metrics['peakPrivateBytes'] = medianMetric(peakPrivateSamples, 'bytes', 'lower')
      metrics['peakWorkingSetBytes'] = medianMetric(peakWorkingSetSamples, 'bytes', 'lower')
      metrics['startupProcessCountMax'] = {
        value: Math.max(...processCountSamples),
        unit: 'count',
        direction: 'lower',
        samples: processCountSamples,
      }
    }
    const aggregateProcess: TreeSummary | undefined = lastProcess
      ? {
          ...lastProcess,
          peakPrivateBytes: Math.round(median(measuredProcesses.map(item => item.peakPrivateBytes))),
          peakWorkingSetBytes: Math.round(median(measuredProcesses.map(item => item.peakWorkingSetBytes))),
          processCountMax: Math.max(...measuredProcesses.map(item => item.processCountMax)),
        }
      : undefined
    return {
      status: assertions.every(item => item.ok) ? 'passed' : 'failed',
      assertions,
      metrics,
      requiredProcessClasses: ['main', 'service'],
      ...(aggregateProcess ? { process: aggregateProcess } : {}),
      extra: { executable, rounds: perRound, launchLabel: options.warmCache ? 'warm restart with retained profile' : 'process restart (not VM cold snapshot)' },
    }
  } finally {
    rmSync(sandboxHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }
}

async function runS1Scenario(options: OfflineBenchmarkOptions, rawDir: string): Promise<ScenarioResult> {
  const executable = resolveAppExecutable(options)
  if (!executable) {
    return {
      status: 'failed',
      reason: 'install dir does not contain cloudspire.exe (pass --install-dir or --app-exe)',
      assertions: [{ name: 'install-dir-has-executable', ok: false, detail: options.installDir ?? null }],
      metrics: {},
    }
  }
  const sandboxHome = mkdtempSync(join(tmpdir(), 'cloudspire-perf-s1-'))
  const rawFile = join(rawDir, 'S1-idle.jsonl')
  try {
    const result = await launchAppOnce(executable, sandboxHome, 'idle', options.idleSeconds, options.minimizedSeconds, rawFile)
    const assertions: Assertion[] = []
    assertions.push({
      name: 'idle-window-completed',
      ok: Number.isFinite(result.launch.readyMs) && result.launch.inputAccepted === true,
      detail: { readyMs: result.launch.readyMs, inputAccepted: result.launch.inputAccepted, errors: result.launch.errors },
    })
    assertions.push({
      name: 'private-working-set-sampling-complete',
      ok: result.measurementIssues.length === 0,
      detail: result.measurementIssues,
    })
    assertions.push({
      name: 'minimized-window-sampled',
      ok: Boolean(
        result.minimize?.ok === true &&
        result.minimize.wasIconicBefore === false &&
        result.minimize.isIconicAfter === true &&
        result.minimize.isIconicAtEnd === true &&
        result.minimizedSummary &&
        result.minimizedSummary.samples >= 3,
      ),
      detail: {
        minimize: result.minimize ?? null,
        summary: result.minimizedSummary
          ? { samples: result.minimizedSummary.samples, windowSeconds: result.minimizedSummary.windowSeconds }
          : null,
      },
    })
    assertions.push({
      name: 'zero-orphan-processes-after-exit',
      ok: !result.exitInfo || result.exitInfo.leftoverPids.length === 0,
      detail: result.exitInfo ?? null,
    })
    const metrics: Record<string, Metric> = {}
    if (result.normalSummary) {
      metrics['normalSteadyPrivateBytes'] = { value: result.normalSummary.steadyPrivateBytesMedian, unit: 'bytes', direction: 'lower', samples: [result.normalSummary.steadyPrivateBytesMedian] }
      metrics['normalSteadyWorkingSetBytes'] = { value: result.normalSummary.steadyWorkingSetBytesMedian, unit: 'bytes', direction: 'lower', samples: [result.normalSummary.steadyWorkingSetBytesMedian] }
      metrics['normalCpuPercent'] = { value: result.normalSummary.cpuPercent, unit: 'percent', direction: 'lower', samples: [result.normalSummary.cpuPercent] }
      metrics['normalProcessCountMax'] = { value: result.normalSummary.processCountMax, unit: 'count', direction: 'lower', samples: [result.normalSummary.processCountMax] }
    }
    if (result.minimizedSummary) {
      metrics['minimizedSteadyPrivateBytes'] = { value: result.minimizedSummary.steadyPrivateBytesMedian, unit: 'bytes', direction: 'lower', samples: [result.minimizedSummary.steadyPrivateBytesMedian] }
      metrics['minimizedSteadyWorkingSetBytes'] = { value: result.minimizedSummary.steadyWorkingSetBytesMedian, unit: 'bytes', direction: 'lower', samples: [result.minimizedSummary.steadyWorkingSetBytesMedian] }
      metrics['minimizedCpuPercent'] = { value: result.minimizedSummary.cpuPercent, unit: 'percent', direction: 'lower', samples: [result.minimizedSummary.cpuPercent] }
    }
    if (result.processSummary) {
      metrics['peakPrivateBytes'] = { value: result.processSummary.peakPrivateBytes, unit: 'bytes', direction: 'lower', samples: [result.processSummary.peakPrivateBytes] }
      metrics['peakWorkingSetBytes'] = { value: result.processSummary.peakWorkingSetBytes, unit: 'bytes', direction: 'lower', samples: [result.processSummary.peakWorkingSetBytes] }
    }
    return {
      status: assertions.every(item => item.ok) ? 'passed' : 'failed',
      assertions,
      metrics,
      requiredProcessClasses: ['main', 'service'],
      process: result.processSummary,
      extra: {
        executable,
        idleSeconds: options.idleSeconds,
        minimizedSeconds: options.minimizedSeconds,
        normal: result.normalSummary ?? null,
        minimized: result.minimizedSummary ?? null,
        minimize: result.minimize ?? null,
        exitInfo: result.exitInfo ?? null,
        launch: result.launch,
      },
    }
  } finally {
    rmSync(sandboxHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

function fixtureInfo(path: string): { path: string; sha256: string; records: number; bytes: number; manifest?: string } {
  const data = readFileSync(path)
  const manifestPath = `${path}.manifest.json`
  let records = 0
  for (let index = 0; index < data.length; index++) {
    if (data[index] === 10) records++
  }
  return {
    path,
    sha256: createHash('sha256').update(data).digest('hex'),
    records,
    bytes: data.length,
    ...(existsSync(manifestPath) ? { manifest: manifestPath } : {}),
  }
}

export async function runOfflineBenchmark(options: OfflineBenchmarkOptions): Promise<BenchmarkRunReport> {
  mkdirSync(options.out, { recursive: true })
  const rawDir = join(options.out, 'raw')
  mkdirSync(rawDir, { recursive: true })
  const git = gitInfo()
  const executable = resolveAppExecutable(options)
  const build = executable && options.scenarios.some(name => name === 'S0' || name === 'S1')
    ? measureBuild(executable, options.commit ?? git.sha, options.installer)
    : undefined
  const startedAt = new Date().toISOString()
  const fixtures: BenchmarkRunReport['fixtures'] = {}
  for (const [key, path] of [['history10000', options.fixture], ['history100000', options.fixture100k]] as const) {
    if (existsSync(path)) fixtures[key] = fixtureInfo(path)
  }
  const scenarios: Record<string, ScenarioResult> = {}
  for (const scenario of options.scenarios) {
    if (scenario === 'S2-index') scenarios[scenario] = await runIndexScenario(options)
    else if (scenario === 'S2-session-open' || scenario === 'S3-turn-checkpoints') {
      scenarios[scenario] = await runSessionOpenScenario(
        options,
        options.fixture,
        join(options.out, `${scenario}.json`),
        scenario === 'S3-turn-checkpoints',
      )
    } else if (scenario === 'S0') scenarios.S0 = await runS0Scenario(options, rawDir)
    else if (scenario === 'S1') scenarios.S1 = await runS1Scenario(options, rawDir)
    else {
      scenarios[scenario] = {
        status: 'unmeasured',
        reason: `scenario ${scenario} is not implemented by the offline harness in this round`,
        assertions: [{ name: 'scenario-implemented', ok: false, detail: scenario }],
        metrics: {},
      }
    }
  }
  const assertionList: BenchmarkRunReport['assertions'] = []
  for (const [name, scenario] of Object.entries(scenarios)) {
    for (const assertion of scenario.assertions) assertionList.push({ scenario: name, ...assertion })
  }
  const report: BenchmarkRunReport = {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    benchmark: BENCHMARK_NAME,
    label: options.label,
    commit: options.commit ?? git.sha,
    build,
    commitSubject: options.commit && options.commit !== git.sha ? undefined : git.subject,
    startedAt,
    finishedAt: new Date().toISOString(),
    environment: collectEnvironment(),
    options: {
      warmCache: options.warmCache ?? false,
      seed: options.seed,
      rounds: options.rounds,
      warmup: options.warmup,
      scenarios: options.scenarios,
      fixture: options.fixture,
    },
    fixtures,
    scenarios,
    assertions: assertionList,
  }
  writeFileSync(join(options.out, 'run.json'), `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(join(options.out, 'summary.md'), renderRunSummary(report))
  return report
}

function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'n/a'
  return `${(value / 1048576).toFixed(1)} MiB`
}

export function renderRunSummary(report: BenchmarkRunReport): string {
  const lines: string[] = []
  lines.push(`# Offline benchmark: ${report.label}`)
  lines.push('')
  lines.push(`- Commit: ${report.commit} (${report.commitSubject ?? 'unknown'})`)
  lines.push(`- Started: ${report.startedAt} — Finished: ${report.finishedAt}`)
  lines.push(`- Seed: ${report.options.seed}; rounds: ${report.options.rounds}; warmup: ${report.options.warmup}`)
  lines.push('')
  lines.push('| Scenario | Status | Metric | Value | Unit | Samples |')
  lines.push('| --- | --- | --- | ---: | --- | ---: |')
  for (const [name, scenario] of Object.entries(report.scenarios)) {
    for (const [metric, data] of Object.entries(scenario.metrics)) {
      const value = data.value === null ? 'n/a' : data.unit === 'bytes' ? formatBytes(data.value) : data.value.toFixed(2)
      lines.push(`| ${name} | ${scenario.status} | ${metric} | ${value} | ${data.unit} | ${data.samples.length} |`)
    }
    if (Object.keys(scenario.metrics).length === 0) {
      lines.push(`| ${name} | ${scenario.status} | — | — | — | 0 |`)
    }
  }
  lines.push('')
  lines.push('## Assertions')
  lines.push('')
  for (const assertion of report.assertions) {
    lines.push(`- [${assertion.ok ? 'x' : ' '}] ${assertion.scenario}: ${assertion.name}`)
  }
  return `${lines.join('\n')}\n`
}

export async function main(argv: string[] = process.argv.slice(2)) {
  const options = parseOfflineBenchmarkArgs(argv)
  const sandbox = createQualityGateSandbox({ label: 'offline-performance' })
  try {
    Object.assign(process.env, sandbox.env)
    const report = await runOfflineBenchmark(options)
    const mutations = sandbox.detectUserStateMutations()
    report.assertions.push({ scenario: 'user-state-isolation', name: 'guarded-user-state-unchanged', ok: mutations.length === 0, detail: mutations })
    const failed = Object.entries(report.scenarios).filter(([, scenario]) => scenario.status !== 'passed')
    if (options.json) process.stdout.write(`${JSON.stringify(report)}\n`)
    else {
      process.stdout.write(`wrote ${join(options.out, 'run.json')}\n`)
      if (failed.length || mutations.length) {
        process.stdout.write(`scenarios not passed: ${failed.map(([name, scenario]) => `${name}=${scenario.status}`).join(', ')}; user-state mutations: ${mutations.join(', ') || 'none'}\n`)
      }
    }
    writeFileSync(join(options.out, 'run.json'), `${JSON.stringify(report, null, 2)}\n`)
    writeFileSync(join(options.out, 'summary.md'), renderRunSummary(report))
    if (failed.length || mutations.length) process.exitCode = 1
  } finally {
    sandbox.cleanup()
  }
}

if (import.meta.main) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}