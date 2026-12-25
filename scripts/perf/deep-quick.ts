#!/usr/bin/env bun
/**
 * D0 / D9 timed verification runner (`deep-quick-v1`).
 *
 * Enforces strict time limits:
 *   - Global hard deadline: <= 600 seconds (default 600s)
 *   - Per-gate hard budgets: <= 90 seconds each (Q0..Q7 sum = 500s, 100s reserve)
 *
 * Exit codes:
 *   0 = all selected gates passed with valid evidence and zero user-state mutations
 *   1 = functional, contract, validation, or performance failure
 *   2 = missing evidence, blocked, timeout, or inconclusive (no hard failure)
 *
 * Usage:
 *   bun --no-env-file run scripts/perf/deep-quick.ts \
 *     --baseline-manifest artifacts/deep/input/B.json \
 *     --candidate-manifest artifacts/deep/input/C.json \
 *     --seed 096 \
 *     --deadline-seconds 600 \
 *     --out artifacts/deep/result
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { WebSocket } from 'ws'
import { createQualityGateSandbox } from '../quality-gate/sandbox.js'
import { buildDesktopUiSmokePrompt, DESKTOP_UI_SMOKE_ALLOW_SELECTOR, seedDesktopUiSmokeProvider } from '../quality-gate/desktop-smoke/deterministic'
import { DESKTOP_SMOKE_RUN_SELECTOR } from '../quality-gate/desktop-smoke/execute'
import { verifyWorkingTreeContracts, BASELINE_SOURCE_COMMIT } from './deep-contract'
import { benchmarkServerCommand, measureBuild } from './packaged-build'
import { median, startProcessTreeSampler, summarizeTreeSamples, type TreeSummary } from './process-tree-sampler'
import { terminateAppProcessTree } from './windows-process-control'
import { sanitizePath } from '../../src/utils/sessionStoragePortable'

export const DEEP_QUICK_RUNNER = 'deep-quick-v1'
export const MAX_TOTAL_DEADLINE_SECONDS = 600
export const MAX_SINGLE_GATE_SECONDS = 90

export const GATE_BUDGET_SECONDS = {
  Q0: 30,
  Q1: 55,
  Q2: 75,
  Q3: 60,
  Q4: 70,
  Q5: 70,
  Q6: 90,
  Q7: 50,
} as const

export type GateId = keyof typeof GATE_BUDGET_SECONDS
export const ALL_GATES: readonly GateId[] = ['Q0', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']

export type GateStatus = 'passed' | 'failed' | 'blocked' | 'timeout' | 'inconclusive' | 'not_run'
export type ExecutionMode = 'real-packaged' | 'real-loopback' | 'simulated' | 'static-analysis' | 'mixed'

export type BuildManifest = {
  schemaVersion: number
  label: string
  commit: string
  installer: string
  nsisDir?: string
  installDir: string
  appExe: string
  packageSha256: string
  runtimeSha256: string
  signed: boolean
  hostKind: 'electron' | 'tauri'
  platform: string
  arch: string
  uncommittedTreeDigest?: string
  fixtures?: Record<string, string>
}

export type DeepQuickOptions = {
  baselineManifest: string
  candidateManifest: string
  seed: number
  deadlineSeconds: number
  gates: GateId[]
  out: string
  allowSameBuild?: boolean
  sendDelayMs?: number
}

export type GateAssertion = {
  name: string
  ok: boolean
  mode: ExecutionMode
  detail?: unknown
}

export type GateMetricRow = {
  gate: GateId
  scenario: string
  pair?: number
  version: 'B' | 'C' | 'compare'
  timestamp: string
  processClass?: string
  metric: string
  value: number | null
  unit: string
  assertionOk?: boolean
  missingReason?: string
}

export type GateOutcome = {
  gate: GateId
  status: GateStatus
  mode: ExecutionMode
  budgetSeconds: number
  startedAt: string
  finishedAt: string
  elapsedMs: number
  assertions: GateAssertion[]
  passedCount: number
  failedCount: number
  skippedOrUncovered: string[]
  commands: Array<{ command: string; elapsedMs: number; exitCode: number | null; timedOut?: boolean }>
  evidence: string[]
  summary: Record<string, unknown>
  reason?: string
}

export function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

export function parseDeepQuickArgs(argv: string[]): DeepQuickOptions {
  let baselineManifest = ''
  let candidateManifest = ''
  let seed = 96
  let deadlineSeconds = MAX_TOTAL_DEADLINE_SECONDS
  let gates: GateId[] = [...ALL_GATES]
  let out = ''
  let allowSameBuild = false
  let sendDelayMs = 0

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const next = () => {
      const value = argv[++i]
      if (value === undefined) throw new Error(`${arg} requires a value`)
      return value
    }
    if (arg === '--baseline-manifest') baselineManifest = resolve(next())
    else if (arg === '--candidate-manifest') candidateManifest = resolve(next())
    else if (arg === '--seed') {
      const parsed = Number.parseInt(next(), 10)
      if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('--seed must be a non-negative integer')
      seed = parsed
    } else if (arg === '--deadline-seconds') {
      const parsed = Number(next())
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_TOTAL_DEADLINE_SECONDS) {
        throw new Error(`--deadline-seconds must be in (0, ${MAX_TOTAL_DEADLINE_SECONDS}]`)
      }
      deadlineSeconds = parsed
    } else if (arg === '--send-delay-ms') {
      sendDelayMs = Number(next())
      if (!Number.isInteger(sendDelayMs) || sendDelayMs < 0 || sendDelayMs > 2000) throw new Error('Invalid send delay')
    } else if (arg === '--gates') {
      const raw = next().split(',').map(s => s.trim()).filter(Boolean)
      if (raw.length === 0) throw new Error('--gates must not be empty')
      const parsed: GateId[] = []
      for (const item of raw) {
        if (!(item in GATE_BUDGET_SECONDS)) throw new Error(`Unknown gate: ${item}`)
        parsed.push(item as GateId)
      }
      gates = parsed
    } else if (arg === '--out') out = resolve(next())
    else if (arg === '--allow-same-build') allowSameBuild = true
    else throw new Error(`Unknown argument: ${arg}`)
  }

  if (!baselineManifest) throw new Error('--baseline-manifest is required')
  if (!candidateManifest) throw new Error('--candidate-manifest is required')
  if (!out) throw new Error('--out is required')
  if (!existsSync(baselineManifest)) throw new Error(`Baseline manifest not found: ${baselineManifest}`)
  if (!existsSync(candidateManifest)) throw new Error(`Candidate manifest not found: ${candidateManifest}`)

  return { baselineManifest, candidateManifest, seed, deadlineSeconds, gates, out, allowSameBuild, sendDelayMs }
}

export function loadAndValidateManifest(path: string, role: 'baseline' | 'candidate'): BuildManifest {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<BuildManifest>
  const requiredStrings: Array<keyof BuildManifest> = [
    'label',
    'commit',
    'installer',
    'installDir',
    'appExe',
    'packageSha256',
    'runtimeSha256',
    'hostKind',
    'platform',
    'arch',
  ]
  for (const field of requiredStrings) {
    if (typeof parsed[field] !== 'string' || !(parsed[field] as string).trim()) {
      throw new Error(`${role} manifest missing required string field "${field}": ${path}`)
    }
  }
  if (!/^[a-f0-9]{64}$/i.test(parsed.packageSha256!)) {
    throw new Error(`${role} manifest has invalid packageSha256`)
  }
  if (!/^[a-f0-9]{64}$/i.test(parsed.runtimeSha256!)) {
    throw new Error(`${role} manifest has invalid runtimeSha256`)
  }
  return {
    ...(parsed as BuildManifest),
    installer: resolve(parsed.installer!),
    installDir: resolve(parsed.installDir!),
    appExe: resolve(parsed.appExe!),
    ...(parsed.nsisDir ? { nsisDir: resolve(parsed.nsisDir) } : {}),
  }
}

export function assertDistinctBuilds(
  baseline: BuildManifest,
  candidate: BuildManifest,
  allowSameBuild = false,
): { ok: boolean; errors: string[] } {
  const errors: string[] = []
  if (!allowSameBuild) {
    if (baseline.packageSha256.toLowerCase() === candidate.packageSha256.toLowerCase()) {
      errors.push('Baseline and candidate manifests point to the identical installer packageSha256')
    }
    if (baseline.runtimeSha256.toLowerCase() === candidate.runtimeSha256.toLowerCase()) {
      errors.push('Baseline and candidate manifests point to the identical runtimeSha256')
    }
  }
  if (baseline.platform !== candidate.platform || baseline.arch !== candidate.arch) {
    errors.push(`Platform/arch mismatch: baseline=${baseline.platform}/${baseline.arch} candidate=${candidate.platform}/${candidate.arch}`)
  }
  return { ok: errors.length === 0, errors }
}

export function computeImprovementPct(baseline: number, candidate: number, direction: 'lower' | 'higher' = 'lower'): number | null {
  if (!Number.isFinite(baseline) || !Number.isFinite(candidate) || baseline === 0) return null
  return direction === 'lower'
    ? ((baseline - candidate) / Math.abs(baseline)) * 100
    : ((candidate - baseline) / Math.abs(baseline)) * 100
}

export function computeExitCode(outcomes: GateOutcome[], userStateMutations: string[]): number {
  if (userStateMutations.length > 0) return 1
  if (outcomes.some(o => o.status === 'failed')) return 1
  if (outcomes.some(o => o.status === 'blocked' || o.status === 'timeout' || o.status === 'inconclusive' || o.status === 'not_run')) {
    return 2
  }
  return 0
}

// Values are ordered by pair, not launch order (the second pair runs C first).
// Opposite directions or differences smaller than the measurement resolution
// cannot establish a gain. Never use a faster startup to offset slower replies.
export function comparePairedMetric(b: number[], c: number[], targetPct: number, resolution: number) {
  if (b.length !== 2 || c.length !== 2 || [...b, ...c].some(x => !Number.isFinite(x) || x <= 0)) {
    return { status: 'inconclusive' as GateStatus, reason: 'missing samples' }
  }
  const deltas = b.map((value, idx) => value - c[idx]!)
  const gain = computeImprovementPct(median(b), median(c))!
  const faster = deltas.every(value => value > resolution)
  const slower = deltas.every(value => value < -resolution)
  let status: GateStatus = 'passed'
  if (slower && gain < -10) status = 'failed'
  else if (targetPct > 0 && (!faster || gain < targetPct)) status = 'inconclusive'
  else if (gain < -10 || slower) status = 'inconclusive'
  return { status, gain, b, c, deltas, resolution, targetPct }
}

async function runTimedSubprocess(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<{ exitCode: number | null; stdout: string; stderr: string; elapsedMs: number; timedOut: boolean }> {
  const started = Date.now()
  return await new Promise(resolvePromise => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? process.cwd(),
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const finish = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ exitCode, stdout, stderr, elapsedMs: Date.now() - started, timedOut })
    }
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill.exe', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true, timeout: 3000 })
        } else {
          child.kill('SIGKILL')
        }
      } catch { /* best-effort */ }
      finish(null)
    }, Math.max(100, options.timeoutMs))
    child.stdout?.on('data', chunk => {
      if (stdout.length < 512_000) stdout += String(chunk)
    })
    child.stderr?.on('data', chunk => {
      if (stderr.length < 512_000) stderr += String(chunk)
    })
    child.once('error', error => {
      stderr += `\nspawn error: ${String(error)}`
      finish(-1)
    })
    child.once('exit', code => finish(code))
  })
}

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

export function createIsolatedAppEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'SystemDrive', 'PATHEXT', 'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE', 'ProgramFiles', 'ProgramFiles(x86)', 'LANG', 'LC_ALL']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  // Same isolated toolchain on both sides. Do not launch a developer's ACP
  // binaries, credentials helpers or shell plugins on a disposable profile.
  env.PATH = [dirname(process.execPath), ...(process.platform === 'win32'
    ? [join(process.env.SystemRoot!, 'System32'), process.env.SystemRoot!]
    : ['/usr/bin', '/bin'])].join(delimiter)
  env.CLOUDSPIRE_DISABLE_USER_PATH_CHANGES = '1'
  env.CLOUDSPIRE_SKIP_DOTENV = '1'
  env.GIT_CONFIG_NOSYSTEM = '1'
  const configDir = join(home, '.claude')
  const appData = join(home, 'AppData', 'Roaming')
  const localAppData = join(home, 'AppData', 'Local')
  const temp = join(home, 'Temp')
  for (const dir of [configDir, appData, localAppData, temp]) mkdirSync(dir, { recursive: true })
  env.HOME = home
  env.USERPROFILE = home
  env.CLAUDE_CONFIG_DIR = configDir
  env.APPDATA = appData
  env.LOCALAPPDATA = localAppData
  env.XDG_CONFIG_HOME = join(home, '.config')
  env.TEMP = temp
  env.TMP = temp
  env.TMPDIR = temp
  env.ELECTRON_ENABLE_LOGGING = '0'
  env.CLOUDSPIRE_DISABLE_UPDATE_CHECK = '1'
  env.DISABLE_TELEMETRY = '1'
  env.DISABLE_ERROR_REPORTING = '1'
  env.DISABLE_AUTOUPDATER = '1'
  env.CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV = '1'
  return env
}

async function connectCdp(debugPort: number, deadlineMs: number) {
  let target: { id: string; webSocketDebuggerUrl?: string; type?: string } | undefined
  while (Date.now() < deadlineMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1000) })
      const list = (await res.json()) as Array<{ id: string; webSocketDebuggerUrl?: string; type?: string }>
      target = list.find(item => item.type === 'page' && item.webSocketDebuggerUrl)
      if (target) break
    } catch { /* retrying */ }
    await Bun.sleep(80)
  }
  if (!target?.webSocketDebuggerUrl) throw new Error('CDP target not ready before deadline')
  const readyAt = Date.now()
  const socket = new WebSocket(target.webSocketDebuggerUrl, { handshakeTimeout: Math.max(1, deadlineMs - Date.now()) })
  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.once('open', () => resolveOpen())
    socket.once('error', rejectOpen)
  })
  let nextId = 1
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>()
  socket.on('close', () => {
    for (const waiter of pending.values()) waiter.reject(new Error('CDP closed'))
    pending.clear()
  })
  socket.on('error', () => socket.terminate())
  socket.on('message', raw => {
    const msg = JSON.parse(String(raw)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } }
    if (msg.id === undefined) return
    const waiter = pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id)
    if (msg.error) waiter.reject(new Error(msg.error.message ?? 'CDP error'))
    else waiter.resolve(msg.result ?? {})
  })
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolveSend, rejectSend) => {
      const id = nextId++
      const timeout = setTimeout(() => {
        pending.delete(id)
        rejectSend(new Error(`CDP timeout: ${method}`))
      }, 2000)
      pending.set(id, {
        resolve: value => { clearTimeout(timeout); resolveSend(value) },
        reject: error => { clearTimeout(timeout); rejectSend(error) },
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression: string) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) throw new Error(`CDP evaluate error: ${JSON.stringify(res.exceptionDetails)}`)
    return (res.result as { value?: unknown } | undefined)?.value
  }
  return { send, evaluate, readyAt, close: () => { try { socket.close() } catch { /* ignore */ } } }
}

const COMPOSER_READY_EXPR = `(() => {
  const nodes = Array.from(document.querySelectorAll('[data-composer-editor]'));
  const el = nodes.find(n => {
    if (n.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
    const r = n.getBoundingClientRect();
    const s = getComputedStyle(n);
    return r.width > 40 && r.height > 12 && s.visibility !== 'hidden' && s.display !== 'none' && !n.disabled && !n.readOnly;
  });
  if (!el) return { ready: false };
  window.__cloudspireQuickComposer = el;
  el.focus();
  return { ready: true };
})()`

type QuickCdp = Awaited<ReturnType<typeof connectCdp>>

async function sendPrompt(cdp: QuickCdp, prompt: string, deadline: number, delayMs = 0) {
  while (Date.now() < deadline) {
    if ((await cdp.evaluate(COMPOSER_READY_EXPR) as { ready: boolean }).ready) break
    await Bun.sleep(20)
  }
  await cdp.evaluate("window.__cloudspireQuickComposer.focus(); document.execCommand('selectAll', false)")
  await cdp.send('Input.insertText', { text: prompt })
  const button = `window.__cloudspireQuickComposer.closest('[data-testid=empty-session-composer-panel],[data-testid=chat-input-panel]')?.querySelector(${JSON.stringify(DESKTOP_SMOKE_RUN_SELECTOR)})`
  let ready: number | null = null
  while (Date.now() < deadline) {
    if (ready === null && await cdp.evaluate(`(() => {const b=${button};return !!b && !b.disabled})()`)) {
      ready = performance.now()
      if (delayMs) await Bun.sleep(delayMs)
    }
    if (ready !== null) {
      const sent = performance.now()
      if (await cdp.evaluate(`(() => {const b=${button};if(!b || b.disabled)return false;b.click();return true})()`)) {
        return { ready, sent }
      }
    }
    await Bun.sleep(20)
  }
  const state = await cdp.evaluate(`Array.from(document.querySelectorAll('[data-composer-editor]')).map(el=>({
    role: el.closest('[data-testid=empty-session-composer-panel]') ? 'draft' : 'chat',
    visible: !!el.getClientRects().length, selected: el===window.__cloudspireQuickComposer,
    length: el.textContent.length, focus: document.activeElement===el,
    run: Array.from(document.querySelectorAll(${JSON.stringify(DESKTOP_SMOKE_RUN_SELECTOR)})).map(b=>[b.disabled,b.getClientRects().length])
  }))`)
  throw new Error('send button unavailable: ' + prompt.split(' ')[0] + JSON.stringify(state))
}

async function measureFirstTool(cdp: QuickCdp, home: string, deadline: number) {
  const { prompt, target } = buildDesktopUiSmokePrompt(home)
  const audit = join(home, 'mock-tools.jsonl')
  const allow = [DESKTOP_UI_SMOKE_ALLOW_SELECTOR, ...['允许', '允許', '許可', '허용'].map(label => `button[aria-label^="${label}: "]`)].join(',')
  const { sent } = await sendPrompt(cdp, prompt, deadline)
  let approved = false
  while (Date.now() < deadline) {
    if (!approved) {
      if (existsSync(target)) throw new Error('mock Write ran before approval')
      approved = Boolean(await cdp.evaluate(`(() => {
        const b = document.querySelector(${JSON.stringify(allow)})
        if (!b || b.disabled) return false
        b.click()
        return true
      })()`))
    }
    if (approved && existsSync(target) && readFileSync(target, 'utf8') === 'written-through-the-desktop-ui'
        && existsSync(audit) && readFileSync(audit, 'utf8').endsWith('\n')) {
      const events = readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      if (events.length !== 1 || events[0].tool !== 'Write' || !events[0].allowed || events[0].isError) {
        throw new Error('mock Write failed or executed twice')
      }
      return performance.now() - sent
    }
    await Bun.sleep(20)
  }
  const state = await cdp.evaluate(`({
    pending: !!document.querySelector('[data-attention="true"]'),
    writeVisible: document.body.innerText.includes('ui-smoke-output.txt'),
    received: document.body.innerText.includes('Echo: MOCK_TOOL'),
    language: document.documentElement.lang
  })`)
  throw new Error((approved ? 'mock Write result missing ' : 'mock Write approval missing ') + JSON.stringify(state))
}

async function exerciseFiveTabs(cdp: QuickCdp, deadline: number) {
  const items = "document.querySelectorAll('[data-testid=tab-bar] .tab-strip-item[data-active]')"
  const waitFor = async (expression: string, step: string) => {
    while (Date.now() < deadline) {
      if (await cdp.evaluate(expression)) return
      await Bun.sleep(30)
    }
    throw new Error('five tabs: ' + step)
  }
  await waitFor(items + '.length === 1', 'first session')
  for (let n = 2; n <= 5; n++) {
    await cdp.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'n',code:'KeyN',ctrlKey:true,bubbles:true,cancelable:true}))")
    await waitFor("!!document.querySelector('[data-testid=empty-session-composer-panel]')?.getClientRects().length", 'new draft ' + n)
    await cdp.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
    const prompt = 'cloudspire_fixture_' + n
    await sendPrompt(cdp, prompt, deadline)
    await waitFor(`${items}.length === ${n} && document.body.innerText.includes("Echo: ${prompt}")`, 'reply ' + n)
  }
  await cdp.evaluate(items + '[0].click()')
  await waitFor(items + '[0].dataset.active === "true" && !!document.querySelector("[data-testid=chat-input-panel]")', 'switch to first')
  await sendPrompt(cdp, 'cloudspire_follow_up', deadline)
  await waitFor('document.body.innerText.includes("Echo: cloudspire_follow_up")', 'follow-up')
}

export async function runSinglePackagedLaunch(
  manifest: BuildManifest,
  idleSeconds: number,
  deadlineMs: number,
  promptTag: string,
  delayMs = 0,
  withTabs = false,
): Promise<{
  ok: boolean
  windowVisibleMs: number
  inputReadyMs: number
  healthMs: number
  readyMs: number
  sendReadyMs: number | null
  sentMs: number | null
  startupToReplyMs: number | null
  firstToolMs: number | null
  idleWaitMs: number
  tabs?: TreeSummary
  firstReplyMs: number | null
  idleSummary?: TreeSummary
  startupSummary?: TreeSummary
  leftoverPids: number[]
  measurementIssues: string[]
  processBirths: string[]
  errors: string[]
}> {
  const sandboxHome = mkdtempSync(join(tmpdir(), 'cloudspire-dq-q2-'))
  const userDataDir = join(sandboxHome, 'userData')
  mkdirSync(userDataDir, { recursive: true })
  const env = createIsolatedAppEnv(sandboxHome)
  seedDesktopUiSmokeProvider(env.CLAUDE_CONFIG_DIR!)
  env.CLAUDE_CLI_PATH = resolve('src/server/__tests__/fixtures/mock-sdk-cli.ts')
  env.MOCK_SDK_PERSIST_TRANSCRIPT = '1'
  env.MOCK_SDK_TOOL_EXECUTION_LOG = join(sandboxHome, 'mock-tools.jsonl')
  const debugPort = await freePort()
  const startedAt = Date.now()
  const startTick = performance.now()
  const child = spawn(
    manifest.appExe,
    [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${userDataDir}`, '--lang=en-US'],
    { cwd: sandboxHome, env, stdio: 'ignore', windowsHide: true },
  )
  const errors: string[] = []
  child.once('error', err => errors.push(String(err)))
  const sampler = startProcessTreeSampler({
    rootPid: child.pid ?? 0,
    intervalMs: 1000,
    fastIntervalMs: 250,
    fastForMs: 5000,
    maxDurationMs: Math.max(5000, deadlineMs - Date.now()),
  })
  let cdp: Awaited<ReturnType<typeof connectCdp>> | undefined
  try {
    let windowVisibleMs = Number.POSITIVE_INFINITY
    try {
      cdp = await connectCdp(debugPort, Math.min(deadlineMs, startedAt + 12_000))
      windowVisibleMs = cdp.readyAt - startedAt
    } catch (error) {
      errors.push(`cdp: ${String(error)}`)
    }
    let inputReadyMs = Number.POSITIVE_INFINITY
    if (cdp) {
      const inputDeadline = Math.min(deadlineMs, startedAt + 12_000)
      while (Date.now() < inputDeadline) {
        try {
          const probe = (await cdp.evaluate(COMPOSER_READY_EXPR)) as { ready?: boolean } | undefined
          if (probe?.ready) {
            inputReadyMs = Date.now() - startedAt
            break
          }
        } catch { /* settling */ }
        await Bun.sleep(80)
      }
    }
    let serverPort: number | null = null
    const portDeadline = Math.min(deadlineMs, startedAt + 12_000)
    while (!serverPort && Date.now() < portDeadline) {
      for (const snap of sampler.rawSnapshots()) {
        for (const proc of snap.processes) {
          if (proc.cmd && /claude-sidecar/i.test(proc.cmd) && /\bserver\b/i.test(proc.cmd)) {
            const m = proc.cmd.match(/--port\s+(\d+)/)
            if (m) serverPort = Number(m[1])
          }
        }
      }
      if (!serverPort) await Bun.sleep(80)
    }
    let healthMs = Number.POSITIVE_INFINITY
    if (serverPort) {
      const healthDeadline = Math.min(deadlineMs, startedAt + 12_000)
      while (Date.now() < healthDeadline) {
        try {
          const res = await fetch(`http://127.0.0.1:${serverPort}/health`, { signal: AbortSignal.timeout(1000) })
          if (res.ok) {
            healthMs = Date.now() - startedAt
            break
          }
        } catch { /* booting */ }
        await Bun.sleep(60)
      }
    } else {
      errors.push('server port not observed')
    }
    const readyMs = Math.max(windowVisibleMs, inputReadyMs, healthMs)
    let firstReplyMs: number | null = null
    let startupToReplyMs: number | null = null
    let sendReadyMs: number | null = null
    let sentMs: number | null = null
    let firstToolMs: number | null = null
    if (cdp && Number.isFinite(readyMs) && Date.now() + 2000 < deadlineMs) {
      const prompt = `Q2_${promptTag}_${startedAt}`
      const replyDeadline = Math.min(deadlineMs - 1500, Date.now() + 8000)
      try {
        const { ready, sent } = await sendPrompt(cdp, prompt, replyDeadline, delayMs)
        sendReadyMs = ready - startTick
        sentMs = sent - startTick
        while (Date.now() < replyDeadline) {
          if (await cdp.evaluate(`document.body.innerText.includes('Echo: ${prompt}')`)) {
            const reply = performance.now()
            startupToReplyMs = reply - startTick
            firstReplyMs = reply - sent
            break
          }
          await Bun.sleep(20)
        }
      } catch (error) {
        errors.push(String(error))
      }
    }
    const startupCount = sampler.current().length
    if (cdp && firstReplyMs !== null) {
      try {
        firstToolMs = await measureFirstTool(cdp, sandboxHome, Math.min(deadlineMs - 1500, Date.now() + 4500))
      } catch (error) {
        errors.push(String(error))
      }
    }
    const preIdleCount = sampler.current().length
    const idleWaitMs = Math.max(0, Math.min(idleSeconds * 1000, deadlineMs - Date.now() - 1500))
    if (idleWaitMs > 0) await Bun.sleep(idleWaitMs)

    const idleEnd = sampler.current().length
    let tabStart: number | undefined
    if (withTabs && cdp && firstToolMs !== null && deadlineMs - Date.now() > 4000) {
      try {
        await exerciseFiveTabs(cdp, Math.min(deadlineMs - 3400, Date.now() + 6500))
        tabStart = sampler.current().length
        await Bun.sleep(3000)
      } catch (error) {
        errors.push(String(error))
      }
    }
    const allSamples = await sampler.stop()
    const idleSamples = allSamples.slice(preIdleCount, idleEnd)
    const tabs = tabStart === undefined ? [] : allSamples.slice(tabStart)
    const startupSamples = allSamples.slice(0, startupCount)
    const seen = new Set<string>()
    for (const s of allSamples) {
      for (const p of s.processes) seen.add(`${p.name}(${p.cls})`)
    }
    const exitInfo = await terminateAppProcessTree({
      child,
      gracefulClose: cdp
        ? async () => {
            try { await cdp!.send('Browser.close') } catch { /* ignore */ }
            cdp!.close()
            cdp = undefined
          }
        : undefined,
      exePath: manifest.appExe,
      userDataDir,
    })
    return {
      ok:
        Number.isFinite(readyMs) &&
        firstReplyMs !== null &&
        firstToolMs !== null &&
        idleWaitMs === idleSeconds * 1000 &&
        startupSamples.length > 0 && idleSamples.length >= 2 &&
        exitInfo.leftoverPids.length === 0 &&
        sampler.measurementIssues().length === 0 &&
        errors.length === 0,
      windowVisibleMs,
      inputReadyMs,
      healthMs,
      readyMs,
      firstReplyMs,
      startupToReplyMs, sendReadyMs, sentMs, firstToolMs, idleWaitMs,
      tabs: tabs.length >= 2 ? summarizeTreeSamples(tabs, { steadyWindowSeconds: 3, cpuSteadyWindowOnly: true, cores: cpus().length }) : undefined,
      startupSummary: startupSamples.length ? summarizeTreeSamples(startupSamples, { cores: cpus().length }) : undefined,
      idleSummary: idleSamples.length ? summarizeTreeSamples(idleSamples, { steadyWindowSeconds: idleSeconds, cpuSteadyWindowOnly: true, cores: cpus().length }) : undefined,
      leftoverPids: exitInfo.leftoverPids,
      measurementIssues: sampler.measurementIssues(),
      processBirths: [...seen].sort(),
      errors,
    }
  } finally {
    cdp?.close()
    if (child.exitCode === null && child.signalCode === null) {
      await terminateAppProcessTree({ child, exePath: manifest.appExe, userDataDir })
    }
    rmSync(sandboxHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
  }
}

async function runGateQ0(
  baseline: BuildManifest,
  candidate: BuildManifest,
  options: DeepQuickOptions,
  metrics: GateMetricRow[],
): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  const commands: GateOutcome['commands'] = []

  const distinct = assertDistinctBuilds(baseline, candidate, options.allowSameBuild)
  assertions.push({ name: 'baseline-and-candidate-distinct', ok: distinct.ok, mode: 'static-analysis', detail: distinct.errors })

  // Counterexample self-check: same manifest MUST be rejected by assertDistinctBuilds
  const sameCheck = assertDistinctBuilds(baseline, baseline, false)
  assertions.push({
    name: 'counterexample-rejects-same-package',
    ok: !sameCheck.ok,
    mode: 'simulated',
    detail: sameCheck.errors,
  })

  for (const [role, m] of [['B', baseline], ['C', candidate]] as const) {
    const installerExists = existsSync(m.installer)
    const exeExists = existsSync(m.appExe)
    assertions.push({ name: `${role}-files-exist`, ok: installerExists && exeExists, mode: 'static-analysis', detail: { installerExists, exeExists } })
    if (installerExists && exeExists) {
      const measured = measureBuild(m.appExe, m.commit, m.installer)
      const pkgMatch = measured.packageSha256?.toLowerCase() === m.packageSha256.toLowerCase()
      const rtMatch = measured.runtimeSha256.toLowerCase() === m.runtimeSha256.toLowerCase()
      assertions.push({
        name: `${role}-package-sha256-verified`,
        ok: pkgMatch,
        mode: 'static-analysis',
        detail: { expected: m.packageSha256, actual: measured.packageSha256 },
      })
      assertions.push({
        name: `${role}-runtime-sha256-verified`,
        ok: rtMatch,
        mode: 'static-analysis',
        detail: { expected: m.runtimeSha256, actual: measured.runtimeSha256 },
      })
      metrics.push({
        gate: 'Q0',
        scenario: 'identity',
        version: role,
        timestamp: new Date().toISOString(),
        metric: 'installerBytes',
        value: statSync(m.installer).size,
        unit: 'bytes',
        assertionOk: pkgMatch && rtMatch,
      })
    }
  }

  const fixturePath = resolve('artifacts/perf/fixtures/history-10000.jsonl')
  const fixtureManifestPath = `${fixturePath}.manifest.json`
  let fixtureHashOk = false
  if (existsSync(fixturePath) && existsSync(fixtureManifestPath)) {
    const mf = JSON.parse(readFileSync(fixtureManifestPath, 'utf8')) as { sha256?: string; seed?: number; records?: number }
    const actual = sha256File(fixturePath)
    fixtureHashOk = actual === mf.sha256 && mf.seed === options.seed && mf.records === 10000
    assertions.push({
      name: 'fixture-history-10000-verified',
      ok: fixtureHashOk,
      mode: 'static-analysis',
      detail: { seed: mf.seed, records: mf.records, sha256: actual },
    })
  } else {
    assertions.push({ name: 'fixture-history-10000-verified', ok: false, mode: 'static-analysis', detail: 'missing fixture or manifest' })
  }

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q0',
    status: failedCount === 0 ? 'passed' : 'failed',
    mode: 'static-analysis',
    budgetSeconds: GATE_BUDGET_SECONDS.Q0,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: [],
    commands,
    evidence: [options.baselineManifest, options.candidateManifest, fixtureManifestPath],
    summary: { baselineCommit: baseline.commit, candidateCommit: candidate.commit, seed: options.seed },
  }
}

async function runGateQ1(deadlineMs: number, outDir: string): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  const commands: GateOutcome['commands'] = []

  const contract = verifyWorkingTreeContracts(BASELINE_SOURCE_COMMIT)
  assertions.push({
    name: 'appendix-a-desktop-host-and-ipc-parity',
    ok: contract.diff.ok,
    mode: 'static-analysis',
    detail: { summary: contract.diff.summary, errors: contract.diff.errors },
  })
  assertions.push({
    name: 'all-5-locales-parity',
    ok: contract.locales.ok,
    mode: 'static-analysis',
    detail: contract.locales,
  })
  writeFileSync(join(outDir, 'q1-contract.json'), `${JSON.stringify({
    baselineBlobs: { types: contract.baselineHost.blobSha, channels: contract.baselineIpc.blobSha },
    summary: contract.diff.summary,
    locales: contract.locales,
    surfaces: contract.surfaces,
  }, null, 2)}\n`)

  const testFiles = [
    './scripts/perf/deep-contract.test.ts',
    './scripts/perf/offline-benchmark.test.ts',
    './scripts/perf/interleaved-benchmark.test.ts',
    './scripts/perf/desktop-stress.test.ts',
    './scripts/perf/session-open-benchmark.test.ts',
  ]
  const res = await runTimedSubprocess('bun', ['--no-env-file', 'test', ...testFiles], {
    timeoutMs: Math.max(1000, deadlineMs - Date.now()),
  })
  commands.push({ command: `bun --no-env-file test ${testFiles.join(' ')}`, elapsedMs: res.elapsedMs, exitCode: res.exitCode, timedOut: res.timedOut })
  writeFileSync(join(outDir, 'q1-tests.log'), `${res.stdout}\n${res.stderr}`)
  assertions.push({
    name: 'contract-and-harness-counterexample-tests',
    ok: !res.timedOut && res.exitCode === 0,
    mode: 'simulated',
    detail: { exitCode: res.exitCode, timedOut: res.timedOut },
  })

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q1',
    status: res.timedOut ? 'timeout' : failedCount === 0 ? 'passed' : 'failed',
    mode: 'mixed',
    budgetSeconds: GATE_BUDGET_SECONDS.Q1,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: [],
    commands,
    evidence: [join(outDir, 'q1-contract.json'), join(outDir, 'q1-tests.log')],
    summary: { methods: contract.diff.summary.candidateMethods, invokeChannels: contract.diff.summary.candidateInvokeChannels },
  }
}

async function runGateQ2(
  baseline: BuildManifest,
  candidate: BuildManifest,
  deadlineMs: number,
  outDir: string,
  metrics: GateMetricRow[],
  options: DeepQuickOptions,
): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  // Interleaved B->C, C->B (2 pairs, 4 launches total, 6s idle window each)
  const schedule: Array<{ pair: number; version: 'B' | 'C'; manifest: BuildManifest }> = [
    { pair: 1, version: 'B', manifest: baseline },
    { pair: 1, version: 'C', manifest: candidate },
    { pair: 2, version: 'C', manifest: candidate },
    { pair: 2, version: 'B', manifest: baseline },
  ]
  const runs: Array<{ pair: number; version: 'B' | 'C'; result: Awaited<ReturnType<typeof runSinglePackagedLaunch>> }> = []
  let timedOut = false

  for (const [idx, step] of schedule.entries()) {
    const remaining = deadlineMs - Date.now()
    if (remaining < 4000) {
      timedOut = true
      break
    }
    const slotBudget = Math.min(remaining, Math.floor(remaining / (schedule.length - idx)) + 6000)
    const result = await runSinglePackagedLaunch(step.manifest, 6, Date.now() + slotBudget, `p${step.pair}_${step.version}`,
      options.sendDelayMs, options.gates.includes('Q3'))
    runs.push({ pair: step.pair, version: step.version, result })
    const ts = new Date().toISOString()
    if (options.gates.includes('Q3')) {
      metrics.push({ gate: 'Q3', scenario: 'five-tabs', pair: step.pair, version: step.version, timestamp: ts,
        metric: 'fiveTabPrivateBytes', value: result.tabs?.steadyPrivateBytesMedian ?? null,
        unit: 'bytes', assertionOk: result.ok && !!result.tabs })
    }
    for (const metric of ['sendReadyMs', 'sentMs', 'startupToReplyMs', 'firstToolMs', 'idleWaitMs'] as const) {
      metrics.push({ gate: 'Q2', scenario: metric === 'idleWaitMs' ? 'idle-6s' : 'startup', pair: step.pair,
        version: step.version, timestamp: ts, metric, value: result[metric], unit: 'ms',
        assertionOk: result[metric] !== null && result.ok })
    }
    metrics.push(
      { gate: 'Q2', scenario: 'startup', pair: step.pair, version: step.version, timestamp: ts, metric: 'readyMs', value: Number.isFinite(result.readyMs) ? result.readyMs : null, unit: 'ms', assertionOk: result.ok },
      { gate: 'Q2', scenario: 'startup', pair: step.pair, version: step.version, timestamp: ts, metric: 'firstReplyMs', value: result.firstReplyMs, unit: 'ms', assertionOk: result.firstReplyMs !== null },
      { gate: 'Q2', scenario: 'startup', pair: step.pair, version: step.version, timestamp: ts, metric: 'startupPeakPrivateBytes', value: result.startupSummary?.peakPrivateBytes ?? null, unit: 'bytes', assertionOk: result.ok },
      { gate: 'Q2', scenario: 'startup', pair: step.pair, version: step.version, timestamp: ts, metric: 'startupProcessCountMax', value: result.startupSummary?.processCountMax ?? null, unit: 'count', assertionOk: result.ok },
      { gate: 'Q2', scenario: 'idle-6s', pair: step.pair, version: step.version, timestamp: ts, metric: 'idleSteadyPrivateBytes', value: result.idleSummary?.steadyPrivateBytesMedian ?? null, unit: 'bytes', assertionOk: result.ok },
      { gate: 'Q2', scenario: 'idle-6s', pair: step.pair, version: step.version, timestamp: ts, metric: 'idleCpuPercent', value: result.idleSummary?.cpuPercent ?? null, unit: 'percent', assertionOk: result.ok },
    )
  }

  writeFileSync(join(outDir, 'q2-runs.json'), `${JSON.stringify(runs, null, 2)}\n`)
  const bRuns = runs.filter(r => r.version === 'B')
  const cRuns = runs.filter(r => r.version === 'C')
  assertions.push({
    name: 'all-4-interleaved-launches-completed',
    ok: !timedOut && bRuns.length === 2 && cRuns.length === 2,
    mode: 'real-packaged',
    detail: { bCount: bRuns.length, cCount: cRuns.length, timedOut },
  })
  assertions.push({
    name: 'all-launches-ready-reply-and-zero-orphans',
    ok: runs.length === 4 && runs.every(r => r.result.ok),
    mode: 'real-packaged',
    detail: runs.map(r => ({ pair: r.pair, version: r.version, ok: r.result.ok, readyMs: r.result.readyMs, firstReplyMs: r.result.firstReplyMs, leftovers: r.result.leftoverPids, errors: r.result.errors })),
  })

  const bReady = median(bRuns.map(r => r.result.readyMs).filter(Number.isFinite))
  const cReady = median(cRuns.map(r => r.result.readyMs).filter(Number.isFinite))
  const bIdleMem = median(bRuns.map(r => r.result.idleSummary?.steadyPrivateBytesMedian ?? 0).filter(v => v > 0))
  const cIdleMem = median(cRuns.map(r => r.result.idleSummary?.steadyPrivateBytesMedian ?? 0).filter(v => v > 0))
  const bProcMax = Math.max(0, ...bRuns.map(r => r.result.startupSummary?.processCountMax ?? 0))
  const cProcMax = Math.max(0, ...cRuns.map(r => r.result.startupSummary?.processCountMax ?? 0))
  type Launch = typeof runs[number]['result']
  const compare = (get: (r: Launch) => number | undefined | null, target: number, resolution: number) =>
    comparePairedMetric(bRuns.map(r => get(r.result) ?? NaN), cRuns.map(r => get(r.result) ?? NaN), target, resolution)
  const comparisons = {
    readyMs: compare(r => r.readyMs, 15, 80),
    firstReplyMs: compare(r => r.firstReplyMs, 0, 20),
    startupToReplyMs: compare(r => r.startupToReplyMs, 0, 20),
    firstToolMs: compare(r => r.firstToolMs, 0, 20),
    idlePrivateBytes: compare(r => r.idleSummary?.steadyPrivateBytesMedian, 15, 0),
    startupPeakPrivateBytes: compare(r => r.startupSummary?.peakPrivateBytes, 0, 0),
    idleCpuPercent: compare(r => r.idleSummary?.cpuPercent, 0, 0),
    idleCpuSeconds: compare(r => r.idleSummary?.cpuSecondsDelta, 0, 1 / 64),
    idleReadBytes: compare(r => r.idleSummary?.readBytes, 0, 0),
    idleWriteBytes: compare(r => r.idleSummary?.writeBytes, 0, 0),
  }
  const uncertain: string[] = []
  for (const [name, comparison] of Object.entries(comparisons)) {
    if (comparison.status === 'inconclusive') uncertain.push(name)
    else assertions.push({ name: 'performance-' + name, mode: 'real-packaged', ok: comparison.status === 'passed', detail: comparison })
  }

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q2',
    status: timedOut ? 'timeout' : failedCount ? 'failed' : uncertain.length ? 'inconclusive' : 'passed',
    mode: 'real-packaged',
    budgetSeconds: GATE_BUDGET_SECONDS.Q2,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: ['cold-vm-boot-not-measured-in-short-gate', ...uncertain.map(name => 'inconclusive:' + name)],
    commands: [],
    evidence: [join(outDir, 'q2-runs.json')],
    summary: {
      bReadyMedianMs: bReady,
      sendDelayMs: options.sendDelayMs ?? 0,
      isolatedPath: true,
      comparisons,
      cReadyMedianMs: cReady,
      readyImprovementPct: computeImprovementPct(bReady, cReady, 'lower'),
      bIdlePrivateMiB: bIdleMem / 1048576,
      cIdlePrivateMiB: cIdleMem / 1048576,
      idlePrivateImprovementPct: computeImprovementPct(bIdleMem, cIdleMem, 'lower'),
      bStartupProcessMax: bProcMax,
      cStartupProcessMax: cProcMax,
    },
  }
}

async function runGateQ3(deadlineMs: number, outDir: string, metrics: GateMetricRow[]): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  const commands: GateOutcome['commands'] = []

  const tabSamples = (version: 'B' | 'C') => metrics
    .filter(m => m.metric === 'fiveTabPrivateBytes' && m.version === version && m.assertionOk)
    .sort((a, b) => a.pair! - b.pair!).map(m => m.value!)
  const comparison = comparePairedMetric(tabSamples('B'), tabSamples('C'), 20, 0)
  if (comparison.status !== 'inconclusive') {
    assertions.push({ name: 'five-tab-memory', ok: comparison.status === 'passed', mode: 'real-packaged', detail: comparison })
  }
  // Run desktop hiddenSessionRelease + server workspace/cron lifecycle tests in isolated sandbox
  const desktopCmd = ['run', 'test', '--', '--run', 'src/stores/hiddenSessionRelease.test.tsx']
  const dRes = await runTimedSubprocess('bun', desktopCmd, {
    cwd: resolve('desktop'),
    timeoutMs: Math.max(1000, Math.floor((deadlineMs - Date.now()) * 0.5)),
  })
  commands.push({ command: `cd desktop && bun ${desktopCmd.join(' ')}`, elapsedMs: dRes.elapsedMs, exitCode: dRes.exitCode, timedOut: dRes.timedOut })
  writeFileSync(join(outDir, 'q3-desktop.log'), `${dRes.stdout}\n${dRes.stderr}`)
  assertions.push({
    name: 'multi-tab-hidden-release-terminal-and-approval-preservation',
    ok: !dRes.timedOut && dRes.exitCode === 0,
    mode: 'simulated',
    detail: { exitCode: dRes.exitCode, timedOut: dRes.timedOut },
  })

  const serverTests = [
    './src/server/__tests__/d2-lifecycle-perf.test.ts',
    './src/server/__tests__/workspaceWatch.test.ts',
    './src/server/services/scheduledTaskRuntime.test.ts',
  ].filter(f => existsSync(resolve(f)))
  const sRes = serverTests.length > 0
    ? await runTimedSubprocess('bun', ['--no-env-file', 'test', ...serverTests], {
        timeoutMs: Math.max(1000, deadlineMs - Date.now()),
      })
    : { exitCode: 1, stdout: '', stderr: 'no Q3 server test files resolved', elapsedMs: 0, timedOut: false }
  commands.push({ command: `bun --no-env-file test ${serverTests.join(' ')}`, elapsedMs: sRes.elapsedMs, exitCode: sRes.exitCode, timedOut: sRes.timedOut })
  writeFileSync(join(outDir, 'q3-server.log'), `${sRes.stdout}\n${sRes.stderr}`)
  assertions.push({
    name: 'workspace-watch-and-cron-lifecycle-virtual-clock',
    ok: !sRes.timedOut && sRes.exitCode === 0,
    mode: 'real-loopback',
    detail: { exitCode: sRes.exitCode, timedOut: sRes.timedOut, files: serverTests },
  })

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q3',
    status: dRes.timedOut || sRes.timedOut ? 'timeout' : failedCount ? 'failed' : comparison.status,
    mode: 'mixed',
    budgetSeconds: GATE_BUDGET_SECONDS.Q3,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: ['terminal-and-pending-approval-retention-simulated', ...(comparison.status === 'inconclusive' ? ['five-tab-memory-unproven'] : [])],
    commands,
    evidence: [join(outDir, 'q3-desktop.log'), join(outDir, 'q3-server.log')],
    summary: { desktopMs: dRes.elapsedMs, serverMs: sRes.elapsedMs, comparison },
  }
}

async function runSidecarHistoryProbe(
  appExe: string,
  fixturePath: string,
  deadlineMs: number,
): Promise<{ ok: boolean; openWallMs: number | null; pages: number; idsMatch: boolean; error?: string }> {
  const sandbox = createQualityGateSandbox({ label: 'deep-quick-q4' })
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const sessionId = '0b0e1c5e-5e55-4a11-9b0b-0000000b0e1c'
  const workDir = join(sandbox.home, 'workspace')
  mkdirSync(workDir, { recursive: true })
  const projectDir = join(sandbox.configDir, 'projects', sanitizePath(workDir))
  mkdirSync(projectDir, { recursive: true })
  const transcriptPath = join(projectDir, `${sessionId}.jsonl`)

  const rawLines = readFileSync(fixturePath, 'utf8').split('\n').filter(Boolean)
  const rewritten = rawLines.map(line => {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      if ('sessionId' in obj) obj.sessionId = sessionId
      if ('cwd' in obj) obj.cwd = workDir
      return JSON.stringify(obj)
    } catch {
      return line
    }
  })
  writeFileSync(transcriptPath, `${rewritten.join('\n')}\n`)
  const manifest = JSON.parse(readFileSync(`${fixturePath}.manifest.json`, 'utf8')) as { expectedIds: string[] }

  const cmd = benchmarkServerCommand(port, appExe)
  const child = spawn(cmd[0]!, cmd.slice(1), {
    env: { ...createIsolatedAppEnv(sandbox.home), CLAUDE_CONFIG_DIR: sandbox.configDir, CLAUDE_CLI_PATH: resolve('src/server/__tests__/fixtures/mock-sdk-cli.ts') },
    stdio: 'ignore', windowsHide: true,
  })
  try {
    let healthy = false
    const healthDeadline = Math.min(deadlineMs, Date.now() + 12_000)
    while (Date.now() < healthDeadline) {
      try {
        const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1000) })
        if (res.ok) { healthy = true; break }
      } catch { /* booting */ }
      await Bun.sleep(60)
    }
    if (!healthy) return { ok: false, openWallMs: null, pages: 0, idsMatch: false, error: 'sidecar server not healthy' }

    const t0 = performance.now()
    const ids: string[] = []
    let cursor: string | null = null
    let pages = 0
    while (Date.now() < deadlineMs) {
      const url = cursor
        ? `${baseUrl}/api/sessions/${sessionId}/messages?${new URLSearchParams({ cursor })}`
        : `${baseUrl}/api/sessions/${sessionId}/messages?mode=full`
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
      if (!res.ok) return { ok: false, openWallMs: null, pages, idsMatch: false, error: `HTTP ${res.status}` }
      const body = (await res.json()) as { messages?: Array<{ id?: string }>; page?: { nextCursor?: string | null } }
      pages++
      for (const m of body.messages ?? []) if (m.id) ids.push(m.id)
      cursor = body.page?.nextCursor ?? null
      if (!cursor) break
    }
    const openWallMs = performance.now() - t0
    const idsMatch = ids.length === manifest.expectedIds.length && ids.every((id, i) => id === manifest.expectedIds[i])
    return { ok: idsMatch, openWallMs, pages, idsMatch }
  } finally {
    try {
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill.exe', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true, timeout: 3000 })
      } else {
        child.kill('SIGKILL')
      }
    } catch { /* ignore */ }
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        sandbox.cleanup()
        break
      } catch {
        if (attempt === 7) break
        await Bun.sleep(200)
      }
    }
  }
}

async function runGateQ4(
  baseline: BuildManifest,
  candidate: BuildManifest,
  deadlineMs: number,
  outDir: string,
  metrics: GateMetricRow[],
): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  const commands: GateOutcome['commands'] = []
  const fixturePath = resolve('artifacts/perf/fixtures/history-10000.jsonl')

  // 1. Compare packaged B vs C sidecar 10k history open
  const history = { B: [] as number[], C: [] as number[] }
  for (const version of ['B', 'C', 'C', 'B'] as const) {
    if (Date.now() >= deadlineMs) break
    const pair = history[version].length + 1
    const exe = version === 'B' ? baseline.appExe : candidate.appExe
    const probe = await runSidecarHistoryProbe(exe, fixturePath, Math.min(deadlineMs, Date.now() + 12_000))
    history[version].push(probe.ok ? probe.openWallMs! : NaN)
    metrics.push({ gate: 'Q4', scenario: 'history-10k', version, pair, timestamp: new Date().toISOString(),
      metric: 'fullOpenMs', value: probe.openWallMs, unit: 'ms', assertionOk: probe.ok })
    assertions.push({ name: '10k-history-exact-id-parity-' + version + pair, ok: probe.ok, mode: 'real-packaged', detail: probe })
  }
  const comparison = comparePairedMetric(history.B, history.C, 20, 0)

  // 2. Bounded history + large output + streaming UI tests
  const serverHistTests = [
    './src/server/services/boundedSessionHistory.test.ts',
    './src/server/__tests__/d3-history-index-perf.test.ts',
  ]
  const serverHistTest = await runTimedSubprocess('bun', ['--no-env-file', 'test', ...serverHistTests], {
    timeoutMs: Math.max(1000, Math.floor((deadlineMs - Date.now()) * 0.45)),
  })
  commands.push({ command: `bun --no-env-file test ${serverHistTests.join(' ')}`, elapsedMs: serverHistTest.elapsedMs, exitCode: serverHistTest.exitCode, timedOut: serverHistTest.timedOut })
  writeFileSync(join(outDir, 'q4-history.log'), `${serverHistTest.stdout}\n${serverHistTest.stderr}`)
  assertions.push({
    name: 'bounded-history-and-stateful-reducer-tests',
    ok: !serverHistTest.timedOut && serverHistTest.exitCode === 0,
    mode: 'real-loopback',
    detail: { exitCode: serverHistTest.exitCode },
  })

  const uiCmd = ['run', 'test', '--', '--run', 'src/__tests__/perfOptimizations.test.tsx', 'src/__tests__/d4StreamingRenderPerf.test.tsx', 'src/components/chat/ActivityGroup.rerender.test.tsx']
  const uiRes = await runTimedSubprocess('bun', uiCmd, {
    cwd: resolve('desktop'),
    timeoutMs: Math.max(1000, deadlineMs - Date.now()),
  })
  commands.push({ command: `cd desktop && bun ${uiCmd.join(' ')}`, elapsedMs: uiRes.elapsedMs, exitCode: uiRes.exitCode, timedOut: uiRes.timedOut })
  writeFileSync(join(outDir, 'q4-ui.log'), `${uiRes.stdout}\n${uiRes.stderr}`)
  assertions.push({
    name: 'streaming-ui-render-count-and-focus-parity',
    ok: !uiRes.timedOut && uiRes.exitCode === 0,
    mode: 'simulated',
    detail: { exitCode: uiRes.exitCode },
  })

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q4',
    status: serverHistTest.timedOut || uiRes.timedOut ? 'timeout' : failedCount ? 'failed' : comparison.status,
    mode: 'mixed',
    budgetSeconds: GATE_BUDGET_SECONDS.Q4,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: ['packaged-full-image-and-render-count-not-measured'],
    commands,
    evidence: [join(outDir, 'q4-history.log'), join(outDir, 'q4-ui.log')],
    summary: { comparison },
  }
}

async function runGateQ5(deadlineMs: number, outDir: string): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  const commands: GateOutcome['commands'] = []

  // Desktop host contract + Electron IPC/updater/terminal/preview/browser tests
  const desktopHostCmd = ['run', 'test', '--', '--run', 'src/lib/desktopHost/contract.test.ts', 'src/lib/desktopHost/electronHost.test.ts']
  const dhFiles = ['src/lib/desktopHost/contract.test.ts', 'src/lib/desktopHost/electronHost.test.ts'].filter(f => existsSync(resolve('desktop', f)))
  const dhRes = await runTimedSubprocess('bun', ['run', 'test', '--', '--run', ...dhFiles], {
    cwd: resolve('desktop'),
    timeoutMs: Math.max(1000, Math.floor((deadlineMs - Date.now()) * 0.45)),
  })
  commands.push({ command: `cd desktop && bun run test -- --run ${dhFiles.join(' ')}`, elapsedMs: dhRes.elapsedMs, exitCode: dhRes.exitCode, timedOut: dhRes.timedOut })
  writeFileSync(join(outDir, 'q5-desktop-host.log'), `${dhRes.stdout}\n${dhRes.stderr}`)
  assertions.push({
    name: 'desktop-host-and-browser-fallback-contract',
    ok: !dhRes.timedOut && dhRes.exitCode === 0,
    mode: 'simulated',
    detail: { exitCode: dhRes.exitCode, files: dhFiles },
  })

  // Electron main services subset (capabilities, sidecarManager, serverRuntime, updater, terminal)
  const electronTests = [
    './electron/ipc/capabilities.test.ts',
    './electron/services/sidecarManager.test.ts',
    './electron/services/serverRuntime.test.ts',
    './electron/services/updater.test.ts',
  ].filter(f => existsSync(resolve('desktop', f)))
  const elRes = await runTimedSubprocess('bun', ['--no-env-file', 'test', ...electronTests], {
    cwd: resolve('desktop'),
    timeoutMs: Math.max(1000, deadlineMs - Date.now()),
  })
  commands.push({ command: `cd desktop && bun --no-env-file test ${electronTests.join(' ')}`, elapsedMs: elRes.elapsedMs, exitCode: elRes.exitCode, timedOut: elRes.timedOut })
  writeFileSync(join(outDir, 'q5-electron.log'), `${elRes.stdout}\n${elRes.stderr}`)
  assertions.push({
    name: 'electron-host-services-and-updater-contract',
    ok: !elRes.timedOut && elRes.exitCode === 0,
    mode: 'real-loopback',
    detail: { exitCode: elRes.exitCode, files: electronTests },
  })

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q5',
    status: dhRes.timedOut || elRes.timedOut ? 'timeout' : failedCount === 0 ? 'passed' : 'failed',
    mode: 'mixed',
    budgetSeconds: GATE_BUDGET_SECONDS.Q5,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: ['macos-and-linux-native-hosts-not-available-on-win32'],
    commands,
    evidence: [join(outDir, 'q5-desktop-host.log'), join(outDir, 'q5-electron.log')],
    summary: { desktopHostMs: dhRes.elapsedMs, electronMs: elRes.elapsedMs },
  }
}

async function runGateQ6(
  baseline: BuildManifest,
  candidate: BuildManifest,
  deadlineMs: number,
  outDir: string,
  metrics: GateMetricRow[],
): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  const commands: GateOutcome['commands'] = []
  const uncovered: string[] = []

  const requiredAssets = [
    'cloudspire.exe',
    'resources/app.asar',
    'resources/app.asar.unpacked/dist/index.html',
    'resources/app.asar.unpacked/dist/m/index.html',
    'resources/app.asar.unpacked/src-tauri/binaries/claude-sidecar-x86_64-pc-windows-msvc.exe',
    'resources/app.asar.unpacked/src-tauri/binaries/cloudflared-x86_64-pc-windows-msvc.exe',
    'resources/app.asar.unpacked/src-tauri/binaries/rg.exe',
    'resources/app.asar.unpacked/src-tauri/binaries/agent-desktop.exe',
    'resources/app.asar.unpacked/node_modules/node-pty',
    'resources/app.asar.unpacked/node_modules/@img/sharp-win32-x64',
    'LICENSES.chromium.html',
  ]

  const sizes: Record<'B' | 'C', { installerBytes: number; appFilesBytes: number }> = {
    B: { installerBytes: statSync(baseline.installer).size, appFilesBytes: 0 },
    C: { installerBytes: statSync(candidate.installer).size, appFilesBytes: 0 },
  }

  for (const [role, m] of [['B', baseline], ['C', candidate]] as const) {
    const missing = requiredAssets.filter(rel => !existsSync(join(m.installDir, rel)))
    assertions.push({
      name: `${role}-required-offline-assets-present`,
      ok: missing.length === 0,
      mode: 'static-analysis',
      detail: { missing },
    })
    if (m.nsisDir && existsSync(m.nsisDir)) {
      const invOut = join(outDir, `q6-inventory-${role}`)
      const invRes = await runTimedSubprocess('bun', [
        '--no-env-file', 'run', 'scripts/perf/package-inventory.ts',
        '--label', role,
        '--installer', m.installer,
        '--nsis-dir', m.nsisDir,
        '--app-dir', m.installDir,
        '--out', invOut,
      ], { timeoutMs: Math.max(1000, Math.floor((deadlineMs - Date.now()) * 0.35)) })
      commands.push({ command: `bun run scripts/perf/package-inventory.ts --label ${role}`, elapsedMs: invRes.elapsedMs, exitCode: invRes.exitCode, timedOut: invRes.timedOut })
      if (invRes.exitCode === 0) {
        const inv = JSON.parse(readFileSync(join(invOut, 'package-manifest.json'), 'utf8')) as { totals: { applicationFilesBytes: number } }
        sizes[role].appFilesBytes = inv.totals.applicationFilesBytes
      }
    }
    metrics.push(
      { gate: 'Q6', scenario: 'package', version: role, timestamp: new Date().toISOString(), metric: 'installerBytes', value: sizes[role].installerBytes, unit: 'bytes', assertionOk: missing.length === 0 },
      { gate: 'Q6', scenario: 'package', version: role, timestamp: new Date().toISOString(), metric: 'applicationFilesBytes', value: sizes[role].appFilesBytes || null, unit: 'bytes', assertionOk: missing.length === 0 },
    )
  }

  // Size regression guard: C must not exceed B
  const installerNoRegression = sizes.C.installerBytes <= sizes.B.installerBytes
  assertions.push({
    name: 'candidate-installer-not-larger-than-B',
    ok: installerNoRegression,
    mode: 'static-analysis',
    detail: { B: sizes.B.installerBytes, C: sizes.C.installerBytes, deltaBytes: sizes.C.installerBytes - sizes.B.installerBytes },
  })

  // Windows storage recovery self-test (safe isolated temp dir)
  const recRes = await runTimedSubprocess('powershell.exe', [
    '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('desktop/build/recover-legacy-install-data.ps1'), '-SelfTest',
  ], { timeoutMs: Math.max(1000, deadlineMs - Date.now()) })
  commands.push({ command: 'powershell -File desktop/build/recover-legacy-install-data.ps1 -SelfTest', elapsedMs: recRes.elapsedMs, exitCode: recRes.exitCode, timedOut: recRes.timedOut })
  writeFileSync(join(outDir, 'q6-recovery.log'), `${recRes.stdout}\n${recRes.stderr}`)
  assertions.push({
    name: 'windows-legacy-storage-recovery-selftest',
    ok: !recRes.timedOut && recRes.exitCode === 0,
    mode: 'real-packaged',
    detail: { exitCode: recRes.exitCode },
  })

  // Clean-VM NSIS installer execution cannot be faked with unpacking
  uncovered.push('clean-windows-vm-nsis-install-upgrade-uninstall-not-available-on-shared-host')

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q6',
    status: failedCount > 0 ? 'failed' : uncovered.length ? 'inconclusive' : 'passed',
    mode: 'mixed',
    budgetSeconds: GATE_BUDGET_SECONDS.Q6,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: uncovered,
    commands,
    evidence: [join(outDir, 'q6-recovery.log')],
    summary: {
      bInstallerBytes: sizes.B.installerBytes,
      cInstallerBytes: sizes.C.installerBytes,
      installerReductionPct: computeImprovementPct(sizes.B.installerBytes, sizes.C.installerBytes, 'lower'),
      bAppFilesBytes: sizes.B.appFilesBytes,
      cAppFilesBytes: sizes.C.appFilesBytes,
      appFilesReductionPct: sizes.B.appFilesBytes && sizes.C.appFilesBytes ? computeImprovementPct(sizes.B.appFilesBytes, sizes.C.appFilesBytes, 'lower') : null,
      bSigned: baseline.signed,
      cSigned: candidate.signed,
    },
  }
}

async function runGateQ7(
  priorOutcomes: GateOutcome[],
  deadlineMs: number,
  outDir: string,
): Promise<GateOutcome> {
  const started = Date.now()
  const startedAt = new Date().toISOString()
  const assertions: GateAssertion[] = []
  const commands: GateOutcome['commands'] = []

  const failedPrior = priorOutcomes.filter(o => o.status === 'failed' || o.status === 'timeout')
  assertions.push({
    name: 'no-prior-gate-failures-or-timeouts',
    ok: failedPrior.length === 0,
    mode: 'static-analysis',
    detail: failedPrior.map(o => ({ gate: o.gate, status: o.status })),
  })

  const serverPersistenceTests = [
    './src/server/__tests__/persistence-upgrade.test.ts',
    './src/server/__tests__/desktop-ui-preferences.test.ts',
    './src/server/services/localIndex/traceIndex.test.ts',
    './src/utils/storageMigrationMetadata.test.ts',
    './src/utils/storageRelocations.test.ts',
    './src/server/__tests__/d1-startup-perf.test.ts',
  ]
  const srvRes = await runTimedSubprocess('bun', ['--no-env-file', 'test', ...serverPersistenceTests], {
    timeoutMs: Math.max(1000, Math.floor((deadlineMs - Date.now()) * 0.55)),
  })
  commands.push({ command: `bun --no-env-file test ${serverPersistenceTests.join(' ')}`, elapsedMs: srvRes.elapsedMs, exitCode: srvRes.exitCode, timedOut: srvRes.timedOut })
  writeFileSync(join(outDir, 'q7-server-persistence.log'), `${srvRes.stdout}\n${srvRes.stderr}`)
  assertions.push({
    name: 'server-persistence-upgrade-sqlite-rollback-and-startup-sandbox',
    ok: !srvRes.timedOut && srvRes.exitCode === 0,
    mode: 'real-loopback',
    detail: { exitCode: srvRes.exitCode, timedOut: srvRes.timedOut },
  })

  const deskRes = await runTimedSubprocess('bun', ['run', 'test', '--', '--run', 'src/lib/persistenceMigrations.test.ts'], {
    cwd: resolve('desktop'),
    timeoutMs: Math.max(1000, deadlineMs - Date.now()),
  })
  commands.push({ command: 'cd desktop && bun run test -- --run src/lib/persistenceMigrations.test.ts', elapsedMs: deskRes.elapsedMs, exitCode: deskRes.exitCode, timedOut: deskRes.timedOut })
  writeFileSync(join(outDir, 'q7-desktop-persistence.log'), `${deskRes.stdout}\n${deskRes.stderr}`)
  assertions.push({
    name: 'desktop-localstorage-migrations-and-old-fixture-compatibility',
    ok: !deskRes.timedOut && deskRes.exitCode === 0,
    mode: 'simulated',
    detail: { exitCode: deskRes.exitCode, timedOut: deskRes.timedOut },
  })

  const passedCount = assertions.filter(a => a.ok).length
  const failedCount = assertions.length - passedCount
  return {
    gate: 'Q7',
    status: srvRes.timedOut || deskRes.timedOut ? 'timeout' : failedCount ? 'failed'
      : priorOutcomes.length < 7 || priorOutcomes.some(o => o.status !== 'passed') ? 'inconclusive' : 'passed',
    mode: 'mixed',
    budgetSeconds: GATE_BUDGET_SECONDS.Q7,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    assertions,
    passedCount,
    failedCount,
    skippedOrUncovered: ['windows-posix-0600-mode-and-sqlite3-cli-issue-router-checks-tracked-separately'],
    commands,
    evidence: [join(outDir, 'q7-server-persistence.log'), join(outDir, 'q7-desktop-persistence.log')],
    summary: { priorGatesChecked: priorOutcomes.length, serverMs: srvRes.elapsedMs, desktopMs: deskRes.elapsedMs },
  }
}

export function renderGatesMarkdown(
  outcomes: GateOutcome[],
  totalElapsedMs: number,
  deadlineSeconds: number,
  userStateMutations: string[],
): string {
  const lines = [
    '# D9 限时门禁报告 (`deep-quick-v1`)',
    '',
    `- 总预算：${deadlineSeconds}s | 实际累计耗时：${(totalElapsedMs / 1000).toFixed(2)}s`,
    `- 用户状态隔离校验：${userStateMutations.length === 0 ? 'PASS (0 mutations)' : `FAIL (${userStateMutations.join(', ')})`}`,
    '',
    '| 门禁 | 执行方式 | 预算(s) | 实际耗时(s) | 通过断言 | 失败断言 | 状态 | 未覆盖/备注 |',
    '| --- | --- | ---: | ---: | ---: | ---: | --- | --- |',
  ]
  for (const o of outcomes) {
    lines.push(
      `| ${o.gate} | ${o.mode} | ${o.budgetSeconds} | ${(o.elapsedMs / 1000).toFixed(2)} | ${o.passedCount} | ${o.failedCount} | ${o.status} | ${o.skippedOrUncovered.join('; ') || '—'} |`,
    )
  }
  lines.push('')
  for (const o of outcomes) {
    lines.push(`## ${o.gate} (${o.status})`, '')
    lines.push(`- 起止：${o.startedAt} -> ${o.finishedAt}`)
    lines.push(`- 摘要：\`${JSON.stringify(o.summary)}\``)
    if (o.evidence.length) lines.push(`- 证据：${o.evidence.join(', ')}`)
    for (const a of o.assertions) {
      lines.push(`  - [${a.ok ? 'x' : ' '}] (${a.mode}) ${a.name}`)
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

export async function runDeepQuick(options: DeepQuickOptions): Promise<{
  exitCode: number
  outcomes: GateOutcome[]
  metrics: GateMetricRow[]
  userStateMutations: string[]
}> {
  mkdirSync(options.out, { recursive: true })
  const baseline = loadAndValidateManifest(options.baselineManifest, 'baseline')
  const candidate = loadAndValidateManifest(options.candidateManifest, 'candidate')
  const distinct = assertDistinctBuilds(baseline, candidate, options.allowSameBuild)
  if (!distinct.ok) {
    throw new Error(distinct.errors.join('; '))
  }

  const sandbox = createQualityGateSandbox({ label: 'deep-quick' })
  const runStarted = Date.now()
  const globalDeadlineMs = runStarted + options.deadlineSeconds * 1000
  const outcomes: GateOutcome[] = []
  const metrics: GateMetricRow[] = []

  try {
    for (const gate of options.gates) {
      const remaining = globalDeadlineMs - Date.now()
      if (remaining <= 0) {
        outcomes.push({
          gate,
          status: 'timeout',
          mode: 'static-analysis',
          budgetSeconds: GATE_BUDGET_SECONDS[gate],
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          elapsedMs: 0,
          assertions: [{ name: 'global-deadline-remaining', ok: false, mode: 'static-analysis' }],
          passedCount: 0,
          failedCount: 1,
          skippedOrUncovered: ['global-deadline-exhausted'],
          commands: [],
          evidence: [],
          summary: {},
        })
        continue
      }
      const gateDeadline = Math.min(globalDeadlineMs, Date.now() + GATE_BUDGET_SECONDS[gate] * 1000)
      let outcome: GateOutcome
      if (gate === 'Q0') outcome = await runGateQ0(baseline, candidate, options, metrics)
      else if (gate === 'Q1') outcome = await runGateQ1(gateDeadline, options.out)
      else if (gate === 'Q2') outcome = await runGateQ2(baseline, candidate, gateDeadline, options.out, metrics, options)
      else if (gate === 'Q3') outcome = await runGateQ3(gateDeadline, options.out, metrics)
      else if (gate === 'Q4') outcome = await runGateQ4(baseline, candidate, gateDeadline, options.out, metrics)
      else if (gate === 'Q5') outcome = await runGateQ5(gateDeadline, options.out)
      else if (gate === 'Q6') outcome = await runGateQ6(baseline, candidate, gateDeadline, options.out, metrics)
      else outcome = await runGateQ7(outcomes, gateDeadline, options.out)
      outcomes.push(outcome)
    }

    const userStateMutations = sandbox.detectUserStateMutations()
    const totalElapsedMs = Date.now() - runStarted
    const exitCode = computeExitCode(outcomes, userStateMutations)
    writeFileSync(join(options.out, 'gates.json'), `${JSON.stringify({
      runner: DEEP_QUICK_RUNNER,
      baseline,
      candidate,
      seed: options.seed,
      deadlineSeconds: options.deadlineSeconds,
      totalElapsedMs,
      exitCode,
      userStateMutations,
      environment: {
        platform: process.platform,
        arch: process.arch,
        osRelease: release(),
        cpuModel: cpus()[0]?.model ?? 'unknown',
        logicalCores: cpus().length,
        totalMemoryBytes: totalmem(),
        bun: Bun.version,
        node: process.version,
      },
      outcomes,
    }, null, 2)}\n`)
    writeFileSync(join(options.out, 'gates.md'), renderGatesMarkdown(outcomes, totalElapsedMs, options.deadlineSeconds, userStateMutations))
    writeFileSync(join(options.out, 'metrics.jsonl'), metrics.map(row => JSON.stringify(row)).join('\n') + (metrics.length ? '\n' : ''))
    return { exitCode, outcomes, metrics, userStateMutations }
  } finally {
    sandbox.cleanup()
  }
}

if (import.meta.main) {
  try {
    const options = parseDeepQuickArgs(process.argv.slice(2))
    const { exitCode, outcomes } = await runDeepQuick(options)
    process.stdout.write(
      `[deep-quick-v1] exitCode=${exitCode} gates=${outcomes.map(o => `${o.gate}:${o.status}`).join(',')}\n`,
    )
    process.exitCode = exitCode
  } catch (error) {
    process.stderr.write(`[deep-quick-v1] error: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
