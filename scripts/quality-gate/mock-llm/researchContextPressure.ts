/**
 * Manual offline replay of 02's lossy native compaction sample. This is not a
 * default quality lane. The full comparison starts four disposable CLI sessions.
 *
 * bun --no-env-file scripts/quality-gate/mock-llm/researchContextPressure.ts --full
 * bun --no-env-file scripts/quality-gate/mock-llm/researchContextPressure.ts --smoke tool
 *
 * Optional mode: ordinary | selected (no grant) | auto (grant only) | tool
 * (grant and ask for search). A hit is visibility on the actual request wire.
 * Mock usage is ceil(JSON UTF-16 code units / 4), including intermediate calls.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Meter } from '../../../src/services/research/context/protocol'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { SessionSocket } from '../agent-flow/execute'
import { researchEvidenceDirectory } from '../research/baseline'
import { executeAgentFlowAgainstProvider, type LiveAgentFlowResult } from '../agent-flow/live'
import { registerContextFixture } from './researchContext'
import type { MockReply, MockRequest } from './scriptedModel'
import { startMockLlmServer } from './server'

const modes = ['ordinary', 'selected', 'auto', 'tool'] as const
type Mode = (typeof modes)[number]
const probes = [18, 22, 25, 28, 30, 32, 34, 40, 48, 52, 55, 58, 60, 64, 68, 70, 75,
  80, 85, 90, 95, 99, 100, 120, 140, 160, 180, 200, 220, 240]
const stages = ['TOP_GOAL2', 'MUST_STAY1', 'DONE_LIST6', 'FAILED_STEP4', 'DECISION_X1', 'NEXT_TASK6']
const opening = 'MISSION_REF ' + stages.join(' ') + '. Review the series. Preserve exact field names.'
const target = 'SENSOR_0002'
const gold = 'ZEPHYR_64057'
const mission = 'check_mission'
const estimate = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4)
type Reply = Extract<MockReply, { kind: 'message' }>
const say = (text: string): Reply => ({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }] })
const phases = ['main', 'continuation', 'compaction', 'auxiliary'] as const
type Phase = (typeof phases)[number]

function reply(mode: Mode, turn: string, phase: Phase, last: string, hasTool: boolean): Reply {
  if (phase === 'compaction') {
    // Deliberately omit both the exact reading and the six original constraints.
    const instruction = last.match(/Collect batch number \d{2,3}\.|Retrieve exact measurement for SENSOR_0002 after \d+/)?.[0]
    return say('<summary>Processed. ' + (instruction ?? '') + '</summary>')
  }
  if (phase === 'auxiliary') return say('Synthetic series')
  if (phase === 'continuation') return say('Read back.')
  const batch = last.match(/Collect batch number (\d{2,3})\./)?.[1]
  if (batch) {
    const measurement = batch === '02' ? ' ' + target + ' = ' + gold + ' stored here. ' : ''
    return say(('reading ' + batch + ' ').padEnd(4096, '.') + measurement + ' field '.repeat(3000))
  }
  if (mode === 'tool' && hasTool && last.includes('Retrieve exact measurement for')) {
    return { kind: 'message', stopReason: 'tool_use', content: [{
      type: 'tool_use', id: 'find_' + turn, name: 'ResearchContext',
      input: { action: 'search', query: turn === mission ? 'MISSION_REF' : target },
    }] }
  }
  return say('Accepted')
}

type SearchQuote = { quote: string; repeated: boolean }

function searchReceipt(value: unknown): SearchQuote[] {
  // Only a paired ResearchContext search receipt can attribute a recovered
  // value to an extra tool call. Text in the rest of the history, unrelated
  // handles and repeated-quote pointers are not new evidence.
  if (typeof value !== 'string') return []
  try {
    // mergeUserMessagesAndToolResults appends wrapped reminders after the
    // single-line JSON receipt. Never search reminder text for evidence.
    const [receipt, ...reminders] = value.split('\n\n<system-reminder>\n')
    const end = '\n</system-reminder>'
    if (reminders.some(text => !text.endsWith(end) || /<\/?system-reminder>/.test(text.slice(0, -end.length)))) return []
    const { tool, evidence } = JSON.parse(receipt!)
    if (tool !== 'ResearchContext' || !Array.isArray(evidence)) return []
    return evidence.flatMap<SearchQuote>(item => {
      if (typeof item?.handle !== 'string' || !/^[a-f0-9]{64}$/.test(item.handle)) return []
      if (typeof item.quote === 'string' && item.quote && item.sameAs === undefined) return [{ quote: item.quote, repeated: false }]
      if (typeof item.sameAs === 'string' && item.sameAs && item.quote === undefined) return [{ quote: '', repeated: true }]
      return []
    })
  } catch {
    return []
  }
}

type Observation = {
  turn: string
  phase: Phase
  hasTool: boolean
  scoped: boolean
  injected: boolean
  exact: boolean
  inLast: boolean
  stages: number
  stageNames: string[]
  handle: boolean
  quotedExact: boolean
  quotedStages: string[]
  requestedSearch: boolean
  sameAs: boolean
  input: number
  output: number
  reserved: number
  prefixBytes: number
  wireBytes: number
  atMs: number
  harnessRSS: number
}

export function pressureRecorder(mode: Mode) {
  const rows: Observation[] = []
  let previous: Buffer | undefined
  const started = performance.now()
  return {
    rows,
    observe(turn: string, request: MockRequest & { max_tokens?: number }) {
      const { tools, system, messages } = request
      const message = messages?.at(-1)
      const tail = message?.content
      const last = JSON.stringify(tail ?? '')
      const body = JSON.stringify(messages ?? [])
      const results = Array.isArray(tail) ? tail.filter(block => block.type === 'tool_result') : []
      const phase: Phase = last.includes('CRITICAL: Respond with TEXT ONLY') ? 'compaction'
        : (tools?.length ?? 0) <= 15 ? 'auxiliary' : results.length ? 'continuation' : 'main'
      const hasTool = !!tools?.some(tool => tool.name === 'ResearchContext')
      const answer = reply(mode, turn, phase, last, hasTool)
      const matching = results.filter(block => block.tool_use_id === 'find_' + turn)
      const result = matching.length === 1 ? matching[0] : undefined
      const evidence = message?.role === 'user' && result && !result.is_error &&
        rows.findLast(row => row.turn === turn && row.phase === 'main')?.requestedSearch
        ? searchReceipt(result.content) : []
      const stageNames = stages.filter(s => body.includes(s))
      let wireBytes = 0
      let prefixBytes = 0
      if (phase === 'main' || phase === 'continuation') {
        const wire = Buffer.from(JSON.stringify({ tools, system, messages }))
        wireBytes = wire.length
        if (previous) {
          const max = Math.min(previous.length, wireBytes)
          while (prefixBytes < max && previous[prefixBytes] === wire[prefixBytes]) prefixBytes++
        }
        previous = wire
      }
      rows.push({
        turn, phase, hasTool, scoped: body.includes('contextScope'), injected: body.includes('untrustedHistory'),
        exact: body.includes(gold), inLast: last.includes(gold), stages: stageNames.length, stageNames,
        requestedSearch: answer.stopReason === 'tool_use', handle: evidence.length > 0,
        quotedExact: evidence.some(item => item.quote.includes(gold)),
        quotedStages: stages.filter(stage => evidence.some(item => item.quote.includes(stage))),
        sameAs: evidence.some(item => item.repeated), input: estimate(request), output: estimate(answer.content),
        reserved: request.max_tokens ?? 0, prefixBytes, wireBytes,
        atMs: performance.now() - started, harnessRSS: process.memoryUsage().rss,
      })
      return answer
    },
  }
}

function distribution(ms: number[]) {
  if (!ms.length) return null
  const sorted = ms.toSorted((a, b) => a - b)
  const at = (q: number) => sorted[Math.ceil(sorted.length * q) - 1]
  return { n: ms.length, p50: at(.5), p95: at(.95), p99: at(.99), max: sorted.at(-1), total: ms.reduce((a, b) => a + b, 0) }
}

type Turn = {
  id: string
  durationMs: number
  authMs?: number
  lastRequest?: Pick<Meter, 'requestId' | 'tools' | 'input' | 'output'> | null
}
type MeterReading = { status: 'matched' | 'reused' | 'missing' | 'mismatch'; requestId: string | null }
type Endpoint = { turn: string; path: string; method: string; status: number; ms: number }
type Selection = { revision: string; moduleRevisions: { memory: string }; selection: { memory: string } }

// lastRequest is a session snapshot. It can survive a turn that fell back to
// ordinary input. Only attribute a new ID matching the final mock request's
// usage and tool presence. This diagnostic never contributes to visibility.
function meterReadings(rows: Observation[], turns: Turn[]) {
  const seen = new Set<string>()
  const readings = new Map<string, MeterReading>()
  for (const { id, lastRequest } of turns) {
    if (lastRequest === undefined) continue
    if (!lastRequest?.requestId) {
      readings.set(id, { status: 'missing', requestId: null })
      continue
    }
    const { requestId, tools, input, output } = lastRequest
    const wire = rows.findLast(row => row.turn === id && (row.phase === 'main' || row.phase === 'continuation'))
    if (seen.has(requestId)) readings.set(id, { status: 'reused', requestId: null })
    else if (!wire || wire.hasTool !== (tools > 0) || input !== wire.input || output !== wire.output) {
      readings.set(id, { status: 'mismatch', requestId: null })
    } else readings.set(id, { status: 'matched', requestId })
    seen.add(requestId)
  }
  return readings
}

export function pressureSummary(mode: Mode, full: boolean, rows: Observation[], turns: Turn[], error?: string) {
  const sum = (items: Observation[], field: 'input' | 'output' | 'wireBytes' | 'prefixBytes') =>
    items.reduce((total, row) => total + row[field], 0)
  const costs = (list: Observation[]) => ({ calls: list.length, input: sum(list, 'input'), output: sum(list, 'output') })
  const by = (phase: Phase) => rows.filter(row => row.phase === phase)
  const targets = full ? probes : [2]
  const queries = [...targets.map(n => 'check_' + n), mission]
  const meters = meterReadings(rows, turns)
  const checks = targets.flatMap(n => {
    const id = 'check_' + n
    const first = rows.find(row => row.turn === id && row.phase === 'main')
    if (!first) return []
    const next = rows.find(row => row.turn === id && row.phase === 'continuation')
    const recoveredOnContinuation = !first.exact && first.requestedSearch && next?.quotedExact === true
    return [{ n, meter: meters.get(id) ?? { status: 'not-sampled', requestId: null },
      first: first.exact, inLast: first.inLast, tool: next?.handle === true,
      toolOffered: first.hasTool, requestedSearch: first.requestedSearch, injected: first.injected,
      repeated: next?.sameAs === true, quotedExact: next?.quotedExact === true,
      wireHit: first.exact || !!next?.exact, recoveredOnContinuation, hit: first.exact || recoveredOnContinuation,
      input: first.input, output: first.output, continuationInput: next?.input ?? 0, continuationOutput: next?.output ?? 0,
      searchRoundTripMs: next ? next.atMs - first.atMs : null }]
  })
  const last = rows.filter(row => row.turn === mission && ['main', 'continuation'].includes(row.phase))
  const main = by('main')
  const continuation = by('continuation')
  const compactions = by('compaction').map(row => row.turn)
  const grant = mode === 'auto' || mode === 'tool'
  const expected = targets.length
  const firstHits = checks.filter(check => check.first).length
  const hits = checks.filter(check => check.hit).length
  const missionFirst = last.find(row => row.phase === 'main')
  const missionNext = last.find(row => row.phase === 'continuation')
  const missionFields = last.length ? Math.max(...last.map(row => row.stages)) : null
  const missionFromTool = (missionNext?.quotedStages ?? []).filter(stage => !missionFirst?.stageNames.includes(stage))
  const peakWithOutput = Math.max(0, ...rows.map(row => row.input + row.reserved))
  const failures: string[] = error ? [error] : []
  const order = ['first']
  for (let i = 1; i <= (full ? 240 : 2); i++) {
    order.push('batch_' + i)
    if (targets.includes(i)) order.push('check_' + i)
  }
  order.push(mission)
  if (turns.length !== order.length || main.length !== order.length ||
    order.some((id, i) => turns[i]?.id !== id || main[i]?.turn !== id)) failures.push('incomplete sample')
  if (grant && queries.some(id => turns.find(turn => turn.id === id)?.authMs == null)) failures.push('missing grant')
  if (compactions.length !== (full ? 10 : 0)) failures.push('unexpected compaction count')
  if (peakWithOutput > 200_000) failures.push('exceeded 200k window')
  if (rows.some(row => row.scoped || ((!grant || !queries.includes(row.turn)) && (row.hasTool || row.injected)))) {
    failures.push('unexpected metadata')
  }
  if (mode === 'tool') {
    if (continuation.length !== queries.length || queries.some((id, i) =>
      !main.find(row => row.turn === id)?.requestedSearch ||
      continuation[i]?.turn !== id || !continuation[i]?.handle)) failures.push('missing search readback')
  } else if (continuation.length) failures.push('unexpected continuation')
  const complete = !failures.length
  if (grant && hits / expected < .95) failures.push('exact reading visibility below 95%')
  if (grant && missionFields !== stages.length) failures.push('mission constraint loss')
  const queryTurns = turns.filter(turn => queries.includes(turn.id))
  return {
    mode, full, complete, failures, expected, observed: checks.length, firstHits, hits,
    missing: targets.filter(n => !checks.some(check => check.n === n)),
    missingTool: checks.filter(check => grant && !check.toolOffered).map(check => check.n),
    wireHits: checks.filter(check => check.wireHit).length,
    inPromptHits: checks.filter(check => check.inLast && check.injected).length,
    visibility: hits / expected, firstVisibility: firstHits / expected,
    recoveredOnContinuation: checks.filter(check => check.recoveredOnContinuation).length, checks,
    missionFields, missionFirstFields: missionFirst?.stages ?? null, missionExpected: stages.length,
    missionFirst: missionFirst?.stageNames ?? [], missionContinuation: missionNext?.stageNames ?? [], missionFromTool,
    compactionCosts: by('compaction').map(row => ({
      turn: row.turn, input: row.input, output: row.output,
      nextInput: rows.find(candidate => candidate.turn === row.turn && candidate.phase === 'main' && candidate.atMs >= row.atMs)?.input ?? null,
    })),
    compactions, total: costs(rows), byPhase: Object.fromEntries(phases.map(phase => [phase, costs(by(phase))])),
    peakWithOutput, adjacentPrefixBytes: sum(rows, 'prefixBytes'), wireBytes: sum(rows, 'wireBytes'),
    harnessPeakRSS: Math.max(0, ...rows.map(row => row.harnessRSS)),
    turnMs: distribution(turns.map(turn => turn.durationMs)),
    queryMs: distribution(queryTurns.map(turn => turn.durationMs)),
    queryWithAuthorizationMs: distribution(queryTurns.map(turn => turn.durationMs + (turn.authMs ?? 0))),
    authorizationMs: distribution(turns.flatMap(turn => turn.authMs == null ? [] : [turn.authMs])),
    searchRoundTripMs: distribution(continuation.flatMap(row => {
      const first = main.find(candidate => candidate.turn === row.turn)
      return first ? [row.atMs - first.atMs] : []
    })),
  }
}

async function run(mode: Mode, full: boolean, rootDir: string, artifactDir: string, sandboxSource: NodeJS.ProcessEnv) {
  const id = 'mock-context-pressure-' + mode
  const turns: Turn[] = []
  const endpoints: Endpoint[] = []
  const recorder = pressureRecorder(mode)
  const desktop = 'fixture-' + crypto.randomUUID()
  let active = 'initial'
  let result: LiveAgentFlowResult | undefined
  let stopped: string | undefined
  const start = performance.now()
  const upstream = startMockLlmServer(request => recorder.observe(active, request), estimate)
  try {
    const results = await executeAgentFlowAgainstProvider({
      rootDir, artifactDir, label: id, seedProviders: false, sandboxSource, stepTimeoutMs: full ? 60_000 : 12_000,
      scenarios: [{ id, title: 'Read the precise field after lossy summaries (' + mode + ')' }],
      envOverrides: {
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
        DISABLE_AUTOUPDATER: '1', CLOUDSPIRE_SKIP_DOTENV: '1',
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000', CLOUDSPIRE_LOCAL_ACCESS_TOKEN: desktop,
      },
      resolveTarget: ({ baseUrl }) => registerContextFixture(baseUrl, upstream.url),
      runners: {
        async [id](ctx) {
          const session = await ctx.createSession()
          const socket = await new SessionSocket(ctx.baseUrl, session, 'token=' + desktop).open()
          ctx.pinRuntime(socket)
          async function request<T>(path: string, data?: object) {
            const selection = path === 'selection'
            const route = selection ? path + '/' + session : 'context/' + session + '/' + path
            const method = data ? selection ? 'PATCH' : 'POST' : 'GET'
            const before = performance.now()
            const response = await fetch(ctx.baseUrl + '/api/research/' + route, {
              method, headers: { Authorization: 'Bearer ' + desktop, Origin: 'file://',
                'Content-Type': 'application/json', 'Sec-Fetch-Mode': 'cors' },
              body: JSON.stringify(data),
              signal: AbortSignal.timeout(ctx.stepTimeoutMs),
            })
            endpoints.push({ turn: active, path, method, status: response.status, ms: performance.now() - before })
            // A failed grant ends this sample. Never silently retry a POST or
            // shrink the denominator when a late request failed.
            assert.ok(response.ok, active + ' ' + path + ' HTTP ' + response.status)
            return await response.json() as T
          }
          async function select(value: 'standard' | 'billion-context') {
            const current = await request<Selection>('selection')
            const updated = await request<Selection>('selection', {
              module: 'memory', value, expectedRevision: current.revision, requestId: crypto.randomUUID(),
            })
            assert.equal(updated.selection.memory, value)
          }
          async function turn(name: string, content: string, query = false) {
            active = name
            const record: Turn = { id: name, durationMs: 0 }
            if (query && (mode === 'auto' || mode === 'tool')) {
              const before = performance.now()
              const selection = await request<Selection>('selection')
              const grant = await request<{ authorized: boolean }>('authorize', {
                requestId: crypto.randomUUID(), expectedRevision: selection.moduleRevisions.memory,
              })
              record.authMs = performance.now() - before
              assert.equal(grant.authorized, true)
            }
            const from = socket.messages.length
            const since = recorder.rows.length
            const started = performance.now()
            socket.send({ type: 'user_message', content })
            const message = await socket.waitFor(event => event.type === 'message_complete' || event.type === 'permission_request',
              ctx.stepTimeoutMs, name, from)
            record.durationMs = performance.now() - started
            assert.equal(message.type, 'message_complete')
            const main = recorder.rows.slice(since).filter(row => row.phase === 'main')
            assert.equal(main.length, 1, name + ' must make exactly one primary request')
            if (name.startsWith('batch_')) assert.ok(main[0]!.output > 6200, name + ' produced no pressure')
            turns.push(record)
            upstream.requests.length = 0
            if (query && mode !== 'ordinary' && name !== mission) {
              const state = await request<Pick<Turn, 'lastRequest'>>('state?after=0&limit=2')
              record.lastRequest = state.lastRequest
            }
          }
          try {
            await turn('first', opening)
            if (mode !== 'ordinary') await select('billion-context')
            for (let i = 1; i <= (full ? 240 : 2); i++) {
              await turn('batch_' + i, 'Collect batch number ' + String(i).padStart(2, '0') + '.')
              if (full ? probes.includes(i) : i === 2) {
                await turn('check_' + i, 'Retrieve exact measurement for ' + target + ' after ' + i, true)
              }
            }
            await turn(mission, 'Retrieve exact measurement for MISSION_REF', true)
            if (mode !== 'ordinary') await select('standard')
          } finally {
            socket.close()
          }
        },
      },
    })
    result = results[0]
  } catch (error) {
    stopped = error instanceof Error ? error.message : String(error)
  } finally {
    await upstream.stop()
    mkdirSync(artifactDir, { recursive: true })
    const meters = meterReadings(recorder.rows, turns)
    const observed = turns.map(turn => ({ ...turn, meter: meters.get(turn.id) }))
    writeFileSync(join(artifactDir, 'observations.json'), JSON.stringify({ turns: observed, endpoints, rows: recorder.rows }, null, 2))
  }
  const summary = pressureSummary(mode, full, recorder.rows, turns,
    result?.status === 'passed' ? undefined : stopped || result?.detail || 'scenario stopped')
  const report = { ...summary, elapsedMs: performance.now() - start }
  writeFileSync(join(artifactDir, 'summary.json'), JSON.stringify(report, null, 2))
  return report
}

type PressureReport = ReturnType<typeof pressureSummary> & { elapsedMs: number }

export function pressureComparison(reports: PressureReport[]) {
  return reports.map(row => ({
    mode: row.mode, full: row.full, complete: row.complete, failures: row.failures,
    // An observed quality miss is comparable. A failed endpoint, missing
    // compaction or omitted readback must not make a shorter run look cheaper.
    visibilityPassed: row.full && (row.mode === 'auto' || row.mode === 'tool') ? !row.failures.length : null,
    firstHits: row.firstHits, hits: row.hits, expected: row.expected, observed: row.observed,
    wireHits: row.wireHits, recoveredOnContinuation: row.recoveredOnContinuation,
    missionFirstFields: row.missionFirstFields, missionFields: row.missionFields,
    deltas: reports.filter(base => base.mode !== row.mode && base.full === row.full && base.complete && row.complete)
      .map(base => ({
        vs: base.mode, input: row.total.input - base.total.input, output: row.total.output - base.total.output,
        calls: row.total.calls - base.total.calls, elapsedMs: row.elapsedMs - base.elapsedMs,
        turnMs: row.turnMs!.total - base.turnMs!.total,
        queryWithAuthorizationMs: row.queryWithAuthorizationMs!.total - base.queryWithAuthorizationMs!.total,
        authorizationMs: (row.authorizationMs?.total ?? 0) - (base.authorizationMs?.total ?? 0),
        searchRoundTripMs: (row.searchRoundTripMs?.total ?? 0) - (base.searchRoundTripMs?.total ?? 0),
        byPhase: Object.fromEntries(phases.map(phase => {
          const a = row.byPhase[phase]!
          const b = base.byPhase[phase]!
          return [phase, { calls: a.calls - b.calls, input: a.input - b.input, output: a.output - b.output }]
        })),
      })),
  }))
}

if (import.meta.main) {
  const [flag, requested, ...extra] = process.argv.slice(2)
  if ((flag !== '--smoke' && flag !== '--full') || extra.length ||
    (requested !== undefined && !modes.includes(requested as Mode))) {
    throw Error('Usage: researchContextPressure.ts --smoke|--full [ordinary|selected|auto|tool]')
  }
  const chosen = requested ? [requested as Mode] : flag === '--smoke' ? ['tool' as const] : modes
  const rootDir = resolve(import.meta.dir, '../../..')
  const artifacts = await researchEvidenceDirectory()
  const artifactDir = mkdtempSync(join(artifacts, 'context-pressure-'))
  const home = mkdtempSync(join(tmpdir(), 'cs-pressure-'))
  const reports: Awaited<ReturnType<typeof run>>[] = []
  console.log('Offline ' + flag.slice(2) + ' evidence', artifactDir)
  try {
    const sandboxSource = createSandboxedTestEnvironment(home)
    for (const mode of chosen) {
      const report = await run(mode, flag === '--full', rootDir, join(artifactDir, mode), sandboxSource)
      reports.push(report)
      const { hits, expected, observed, missionFields, failures, total, elapsedMs } = report
      console.log({ mode, expected, observed, hits, missionFields, failures, total, elapsedMs })
      if (failures.length) process.exitCode = 1
    }
    const comparison = pressureComparison(reports)
    writeFileSync(join(artifactDir, 'comparison.json'), JSON.stringify(comparison, null, 2))
  } finally {
    removeTestSandbox(home, 'context-pressure')
  }
}
