// A real Linux server and disposable CLI sessions. Only the model is scripted.
// Opt in through run.ts --full soak. This does not measure Electron or Windows.
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { median } from '../../perf/process-tree-sampler.js'
import { executeAgentFlowAgainstProvider, type LiveContext } from '../agent-flow/live.js'
import { registerContextFixture } from '../mock-llm/researchContext.js'
import { runResearchStudy } from '../mock-llm/researchStudy.js'
import { toolResultsSentUpstream } from '../mock-llm/scenarios.js'
import { searchTransportBunOptions } from '../mock-llm/searchTransportOptions.js'
import { startMockLlmServer, type MockLlmServer } from '../mock-llm/server.js'
import { candidateRoot, researchEvidenceDirectory } from './baseline.js'
import { distribution } from './meter.js'

const minute = 60_000
const cycles = 120
const idleMinutes = 10

export function residentBytes(rollup: string) {
  const kib = (name: string) => {
    const field = rollup.split('\n').find(line => line.startsWith(name + ':'))
    const match = field?.match(/:\s+(\d+)\s+kB$/)
    if (!match) throw Error('Missing Linux memory counter ' + name)
    return Number(match[1]) * 1024
  }
  return { rss: kib('Rss'), privateBytes: kib('Private_Clean') + kib('Private_Dirty') }
}

// Read only the owned server. In particular, do not charge the mock upstream's
// recorded traffic, the parent harness, or unrelated processes to this sample.
function sample(pid: number) {
  const root = '/proc/' + pid
  const stat = () => readFileSync(join(root, 'stat'), 'utf8').split(') ').at(-1)!.split(' ')[19]
  const started = stat()
  assert.match(started ?? '', /^\d+$/)
  const memory = residentBytes(readFileSync(join(root, 'smaps_rollup'), 'utf8'))
  const fd = readdirSync(join(root, 'fd')).length
  const children = new Set<string>()
  let tasks = 0
  for (const tid of readdirSync(join(root, 'task'))) {
    try {
      const list = readFileSync(join(root, 'task', tid, 'children'), 'utf8')
      tasks++
      for (const child of list.match(/\d+/g) ?? []) children.add(child)
    } catch (error) {
      if (tid === String(pid) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  assert.ok(tasks > 0, 'Missing task counters')
  assert.equal(stat(), started, 'Server changed during sampling')
  assert.ok(memory.privateBytes > 0 && memory.privateBytes <= memory.rss && fd > 0)
  return { server: pid + ':' + started, ...memory, fd, children: children.size }
}

type Reading = ReturnType<typeof sample> & { index: number; elapsedMs: number }
type Round = Reading & { workMs: number; requests: number; tools: number }

export function assessSoak(initial: ReturnType<typeof sample>, rounds: Round[], idle: Reading[]) {
  assert.equal(rounds.length, cycles)
  assert.equal(idle.length, idleMinutes)
  const rows = [...rounds, ...idle]
  const positive = (v: number) => Number.isSafeInteger(v) && v > 0
  const gaps = rows.map((r, i) => r.elapsedMs - (rows[i - 1]?.elapsedMs ?? 0))
  assert.match(initial.server, /^[1-9]\d*:\d+$/)
  assert.ok([initial, ...rows].every(r => r.server === initial.server &&
    [r.rss, r.privateBytes, r.fd].every(positive) && r.rss >= r.privateBytes &&
    Number.isSafeInteger(r.children) && r.children >= 0), 'Missing or mixed-server samples')
  assert.ok(rows.every((r, i) => r.index === i + 1 && Number.isFinite(r.elapsedMs) &&
    gaps[i]! >= minute - 100), 'Missing or shortened intervals')
  assert.ok(rounds.every(r => positive(r.tools) && positive(r.requests) && Number.isFinite(r.workMs) &&
    r.workMs > 0), 'Missing research work')
  const window = (rows: Reading[]) => ({
    privateBytes: median(rows.map(r => r.privateBytes)), rss: median(rows.map(r => r.rss)),
    fd: median(rows.map(r => r.fd)), children: median(rows.map(r => r.children)),
  })
  const early = window(rounds.slice(20, 40))
  const late = window(rounds.slice(100))
  const quiet = window(idle)
  const memoryBudget = Math.max(32 * 1024 * 1024, early.privateBytes * 0.1)
  const fdBudget = Math.max(10, early.fd * 0.1)
  const checks = {
    privateMemory: Math.max(late.privateBytes, quiet.privateBytes) - early.privateBytes <= memoryBudget,
    descriptors: Math.max(late.fd, quiet.fd) - early.fd <= fdBudget,
    children: late.children <= early.children && quiet.children <= initial.children &&
      idle.at(-1)!.children <= initial.children,
    cadence: rounds.every(r => r.workMs <= minute) && gaps.every(gap => gap <= minute + 1000),
  }
  return { passed: Object.values(checks).every(Boolean), checks, early, late, quiet, memoryBudget, fdBudget,
    workMs: distribution(rounds.map(r => r.workMs)), requests: distribution(rounds.map(r => r.requests)),
    tools: distribution(rounds.map(r => r.tools)) }
}

async function study(ctx: LiveContext, mock: MockLlmServer, used: Set<string>) {
  let created: string | undefined
  try {
    await runResearchStudy({
      ...ctx, async createSession() {
        const id = await ctx.createSession()
        assert.ok(!created && !used.has(id), 'Expected a new research session')
        used.add(id)
        created = id
        return id
      },
    }, () => toolResultsSentUpstream(mock.requests))
    assert.ok(created)
    return mock.requests.length
  } finally {
    if (created) {
      const response = await fetch(ctx.baseUrl + '/api/sessions/' + encodeURIComponent(created), {
        method: 'DELETE', signal: AbortSignal.timeout(10_000),
      })
      await response.arrayBuffer()
      assert.ok(response.ok, 'Session teardown returned ' + response.status)
    }
  }
}

async function run(full: boolean) {
  assert.equal(process.platform, 'linux', 'Linux procfs is required')
  const artifactDir = mkdtempSync(join(await researchEvidenceDirectory(), 'research-soak-'))
  console.log('Soak', artifactDir)
  const rounds: Round[] = []
  const idle: Reading[] = []
  let initial: ReturnType<typeof sample> | undefined
  const used = new Set<string>()
  const mock = startMockLlmServer()
  const mode = full ? 'full' : 'smoke'
  const record = (row: Reading) => appendFileSync(join(artifactDir, 'samples.jsonl'), JSON.stringify(row) + '\n')
  const summary = (details: object) => writeFileSync(join(artifactDir, 'summary.json'),
    JSON.stringify({ mode, initial, cycles: rounds.length, idleSamples: idle.length, ...details }, null, 2) + '\n')
  const checkTraffic = (expected: number) => {
    assert.equal(mock.imageRequests.length + mock.searchRequests.length, 0)
    assert.equal(mock.requests.length, expected, 'Unexpected model traffic after study completion')
    assert.ok(mock.requests.every(r => r.outcome === 'completed'), 'Incomplete model exchanges')
  }
  try {
    const [result] = await executeAgentFlowAgainstProvider({
      rootDir: candidateRoot, artifactDir, label: 'research-soak', seedProviders: false, stepTimeoutMs: minute,
      sandboxSource: { PATH: process.env.PATH, SHELL: process.env.SHELL, CLAUDE_CONFIG_DIR: join(artifactDir, 'guard') },
      envOverrides: {
        CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
        BUN_OPTIONS: searchTransportBunOptions(join(import.meta.dir, '../mock-llm/searchTransport.ts')),
        MOCK_SEARCH_ORIGIN: mock.url,
      },
      resolveTarget: ({ baseUrl }) => registerContextFixture(baseUrl, mock.url),
      scenarios: [{ id: 'soak', title: 'Independent studies on one Linux server' }],
      runners: {
        async soak(ctx) {
          const pid = ctx.serverProcessId
          assert.ok(pid)
          initial = sample(pid)
          const identity = initial.server
          const start = performance.now()
          let previous = start
          const read = async (index: number): Promise<Reading> => {
            const remaining = previous + minute - performance.now()
            await Bun.sleep(full ? Math.max(0, Math.ceil(remaining)) : 1000)
            const metrics = sample(pid)
            assert.equal(metrics.server, identity)
            previous = performance.now()
            return { index, elapsedMs: previous - start, ...metrics }
          }
          for (let index = 1; index <= (full ? cycles : 3); index++) {
            checkTraffic(0)
            const requests = await study(ctx, mock, used)
            const workMs = performance.now() - previous
            const metrics = await read(index)
            checkTraffic(requests)
            const tools = toolResultsSentUpstream(mock.requests).length
            const row = { requests, tools, workMs, ...metrics }
            mock.requests.length = 0
            rounds.push(row)
            record(row)
          }
          // No traffic during the idle window, only passive procfs observations.
          for (let i = 1; i <= (full ? idleMinutes : 1); i++) {
            const row = await read(rounds.length + i)
            checkTraffic(0)
            idle.push(row)
            record(row)
          }
          const health = await fetch(ctx.baseUrl + '/health', { signal: AbortSignal.timeout(5000) })
          await health.arrayBuffer()
          assert.ok(health.ok)
        },
      },
    })
    if (result?.status !== 'passed') throw Error(result?.detail ?? 'No soak result')
    checkTraffic(0)
    assert.ok(initial)
    const gate = full ? assessSoak(initial, rounds, idle) : null
    summary({ complete: true, gate, durationMs: result.durationMs })
    if (gate && !gate.passed) process.exitCode = 1
  } catch (error) {
    summary({ complete: false, error: error instanceof Error ? error.message : String(error) })
    throw error
  } finally {
    await mock.stop()
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length !== 1 || !['--full', '--smoke'].includes(args[0]!)) throw Error('Choose --smoke or --full')
  await run(args[0] === '--full')
}
