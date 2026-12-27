import assert from 'node:assert/strict'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import type { EventPage, InsightStats } from '../../../src/server/services/research/insights/wire.js'
import { clock, createHistory, east, west } from './insightsFixture.js'
import { distribution } from './meter.js'

const home = process.env.CLOUDSPIRE_TEST_HOME
const args = process.argv.slice(2)
if (!home || !basename(dirname(home)).startsWith('cs-insights-') || process.env.HOME !== home ||
    process.env.CLAUDE_CONFIG_DIR !== join(home, '.claude') ||
    args.length !== 1 || !['--smoke', '--full'].includes(args[0]!)) throw Error('Use insights.ts')
const full = args[0] === '--full'
const warmup = full ? 10 : 1
const repetitions = full ? 50 : 2
const auth = 'Bearer ' + process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN
const measurements: Record<string, unknown> = { warmup, repetitions, stage: 'initialization' }
let requests = 0
const original = globalThis.fetch
globalThis.fetch = new Proxy(original, { apply() { requests++; throw Error('Network disabled') } })

async function measure(sample: (index: number) => Promise<void>) {
  const values: number[] = []
  let cold = 0
  for (let i = 0; i <= warmup + repetitions; i++) {
    const start = performance.now()
    await sample(i)
    const elapsed = performance.now() - start
    if (!i) cold = elapsed
    else if (i > warmup) values.push(elapsed)
  }
  return { cold, hot: distribution(values), values }
}

// Existing diagnostics may log rejected HTTP status codes. Count them
// separately and ensure neither credentials nor source text were logged.
async function files(root: string) {
  const stamps: string[] = []
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const info = await stat(join(root, name), { bigint: true })
    if (!info.isFile()) continue
    const kind = name.startsWith(join('cloudspire', 'diagnostics') + sep)
    if (kind) {
      const log = await readFile(join(root, name), 'utf8')
      assert.ok(!log.includes('Local evidence.') && !log.includes(process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN!))
    }
    stamps.push([kind ? 'diagnostic' : 'state', name, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/'))
  }
  return stamps
}

async function probe(root: string) {
  const history = await createHistory(root, full)
  const { sessions, expected, turns } = history
  const config = join(root, '.claude')
  const beforeServer = await files(config)
  const { handleApiRequest } = await import('../../../src/server/router.js')
  const { withInsights } = await import('../../../src/server/services/research/insights/access.js')
  const { readStats } = await import('../../../src/server/services/research/insights/stats.js')
  const { eventPageSchema, statsSchema } = await import('../../../src/server/services/research/insights/wire.js')
  const { researchLifecycle } = await import('../../../src/server/services/research/lifecycle.js')
  const { id } = sessions[0]!
  const path = '/api/research/selection/' + id
  const summary = '/api/sessions/' + id + '/inspection?includeContext=1&contextOnly=1&summaryOnly=1'
  const renderer = { requestKind: 'local-trusted' as const, localRenderer: true }
  function request(endpoint: string, body?: object) {
    return new Request(new URL(endpoint, 'http://127.0.0.1'), {
      method: !body ? 'GET' : endpoint === path ? 'PATCH' : 'POST', body: body ? JSON.stringify(body) : undefined,
      headers: { Origin: 'file://', Authorization: auth, 'Sec-Fetch-Mode': 'cors', 'Content-Type': 'application/json' },
    })
  }
  async function api(endpoint: string, body?: object, status = 200) {
    const req = request(endpoint, body)
    const response = await handleApiRequest(req, new URL(req.url), renderer)
    assert.equal(response.status, status)
    if (status === 200) return response.json()
  }
  async function select(value: boolean) {
    const before = await api(path)
    const result = await api(path, {
      module: 'insights', value, expectedRevision: before.revision, requestId: crypto.randomUUID(),
    })
    assert.equal(result.selection.insights, value)
    assert.equal(result.selection.memory, 'standard')
    return result.moduleRevisions.insights as string
  }
  const expectedLast = 13530 + turns - 1
  const inspect = async () => {
    const value = await api(summary)
    assert.equal(value.active, false)
    assert.equal(value.contextEstimate?.totalTokens, expectedLast)
  }
  measurements.fixture = { sessions: sessions.length, requestsPerSession: turns, independentChildren: 1,
    transcriptBytes: history.bytes, expected, expectedLast }
  const cpu = process.cpuUsage()
  try {
    measurements.stage = 'ordinary-summary'
    const ordinary = await measure(inspect)
    const initial = await files(config)
    const state = (paths: string[]) => paths.filter(stamp => stamp.startsWith('state/'))
    assert.deepEqual(state(initial), state(beforeServer))
    measurements.ordinaryFileChanges = initial.filter(stamp => !beforeServer.includes(stamp)).length
    measurements.stage = 'selection'
    const revision = await select(true)
    const endpoint = '/api/research/insights/' + id + '/events?revision=' + revision
    const limit = full ? 100 : 4
    const first = endpoint + '&limit=' + limit
    const load = (zone = west, reuse = true) =>
      withInsights(request(endpoint), id, revision, async read => {
        const owner = reuse ? read : { ...read, grant: undefined }
        return statsSchema.parse(await readStats(owner, zone, history.index, clock)) as InsightStats
      })
    const check = (result: InsightStats, delta = 0) => {
      const week = result.periods[1]
      assert.equal(result.sampled, sessions.length)
      assert.equal(result.projects.length, 4)
      assert.equal(week.requests, expected.requests)
      assert.equal(week.measured, expected.measured)
      assert.equal(week.priced, expected.priced)
      assert.equal(week.prompt, expected.prompt + delta)
      assert.equal(week.tokens, expected.tokens + delta)
      assert.equal(week.cacheRead, expected.breakdown.read)
      assert.deepEqual(week.breakdown, { ...expected.breakdown, input: expected.breakdown.input + delta })
      assert.equal(week.saved, null)
      if (full && !delta) assert.ok(Math.abs((week.cost ?? 0) - 330.284325) < 1e-7)
    }
    measurements.stage = 'enabled-summary'
    const enabled = await measure(inspect)
    measurements.summaryMs = { ordinary, enabled }
    measurements.stage = 'timeline'
    const timeline = await measure(async () => {
      const result = eventPageSchema.parse(await api(first))
      assert.equal(result.events.length, limit)
      assert.equal(result.events.at(-1)?.requestId, 'r-0-' + (turns - 1))
    })
    const collected = new Set<string>()
    let pages = 0
    let cursor: string | null = null
    let maxPage = 0
    do {
      const page: EventPage = eventPageSchema.parse(await api(first + (cursor ? '&cursor=' + cursor : '')))
      maxPage = Math.max(maxPage, page.events.length)
      assert.ok(page.events.length <= limit && ++pages <= 2 * turns)
      for (const event of page.events) {
        if (event.kind !== 'request') continue
        assert.ok(event.requestId && !collected.has(event.requestId))
        const index = Number(event.requestId.slice('r-0-'.length))
        assert.ok(index >= 0 && index < turns && event.usage?.input === 1000 + index)
        assert.ok(event.usage.read === 12000 && event.usage.write === 500 && event.usage.output === 30)
        collected.add(event.requestId)
      }
      cursor = page.cursor
    } while (cursor)
    assert.equal(collected.size, turns)
    const child = eventPageSchema.parse(await api(endpoint + '&agentId=child'))
    assert.deepEqual(child.events.map(row => row.requestId), ['child-request'])
    await api(endpoint + '&limit=101', undefined, 400)
    await api('/api/research/insights/' + sessions[1]!.id + '/events?revision=' + revision, undefined, 403)
    await api('/api/research/context/' + id + '/commands', { action: 'preview-compact' }, 403)
    measurements.timeline = { firstPageMs: timeline, pages, maxPage, exactRequests: collected.size, childRequests: 1 }

    measurements.stage = 'dashboard'
    const retained: number[] = []
    const reread: number[] = []
    for (let i = 0; i <= warmup + repetitions; i++) {
      for (const reuse of [i % 2 === 0, i % 2 !== 0]) {
        const start = performance.now()
        const result = await load(west, reuse)
        const elapsed = performance.now() - start
        check(result)
        if (!i || i > warmup) (reuse ? retained : reread).push(elapsed)
      }
    }
    const series = ([cold, ...values]: number[]) => ({ cold, hot: distribution(values), values })
    const westTotals = await load()
    const eastTotals = await load(east)
    check(eastTotals)
    assert.notEqual(westTotals.days.at(-1)?.date, eastTotals.days.at(-1)?.date)
    measurements.dashboard = {
      retainedMs: series(retained), rereadMs: series(reread), totals: westTotals.periods[1],
      losAngelesDay: westTotals.days.at(-1)!.date, shanghaiDay: eastTotals.days.at(-1)!.date,
    }
    measurements.stage = 'read-only'
    const after = await files(config)
    const changedDiagnostics = after.filter(stamp => stamp.startsWith('diagnostic/') && !initial.includes(stamp)).length
    assert.deepEqual(state(after), state(initial))
    measurements.readOnly = { userStateFilesChanged: 0, changedDiagnostics, refusedEngineCommand: true, crossSessionReadDenied: true }
    measurements.stage = 'edit-invalidation'
    const pending = eventPageSchema.parse(await api(first))
    assert.ok(pending.cursor)
    const edits: number[] = []
    for (let i = 0; i <= repetitions + warmup; i++) {
      const delta = 10 * (i + 1)
      await history.rewrite(delta)
      const start = performance.now()
      const changed = await load()
      const elapsed = performance.now() - start
      check(changed, delta)
      if (!i || i > warmup) edits.push(elapsed)
    }
    measurements.changedDashboardMs = series(edits)
    await history.rewrite(0)
    check(await load())
    measurements.stage = 'retry-and-unknown'
    await history.anomalies()
    await api(first + '&cursor=' + pending.cursor, undefined, 409)
    const anomalies = await load()
    const totals = anomalies.periods[1]
    assert.equal(totals.requests, expected.requests + 2)
    assert.equal(totals.measured, expected.measured + 1)
    assert.equal(totals.tokens, expected.tokens + 13530)
    assert.equal(totals.saved, 30)
    assert.equal(anomalies.incomplete, true)
    const events = eventPageSchema.parse(await api(endpoint + '&limit=8'))
    const absent = events.events.find(event => event.requestId === 'missing')
    assert.ok(absent?.usage && Object.values(absent.usage).every(n => n === null))
    measurements.anomalies = { completeRetry: 1, duplicateCharges: 0, unknownAsZero: 0, staleCursorAccepted: 0, saved: 30 }

    measurements.stage = 'revocation'
    await select(false)
    await api(first, undefined, 403)
    await history.restore()
    const revoked = await measure(inspect)
    measurements.summaryMs = { ordinary, enabled, revoked }
    const p95 = Math.max(ordinary.hot.p95, enabled.hot.p95, revoked.hot.p95)
    measurements.summaryGate = { limitMs: 150, passed: full ? p95 <= 150 : null }
    measurements.serviceFetchAttempts = requests
    assert.equal(requests, 0)
    const usage = process.cpuUsage(cpu)
    measurements.resources = {
      processPeakRssKiB: process.resourceUsage().maxRSS, cpuMicroseconds: usage.user + usage.system,
    }
    globalThis.fetch = original
    measurements.stage = 'renderer'
    const { checkDriverSyntax, measureScreen } = await import('./insightsScreen.js')
    checkDriverSyntax()
    if (full) {
      await select(true)
      try {
        measurements.screen = await measureScreen(root, id, warmup, repetitions, handleApiRequest)
      } finally {
        await select(false)
      }
    } else {
      measurements.screen = { status: 'not-run', limitMs: 500 }
    }
    assert.ok(!full || p95 <= 150)
    measurements.stage = 'complete'
  } finally {
    researchLifecycle.close?.()
  }
}

try {
  await probe(home)
} catch (error) {
  measurements.issue = error instanceof assert.AssertionError ? 'assertion' : 'operation'
  process.exitCode = 1
} finally {
  globalThis.fetch = original
  await writeFile(join(home, 'measurement.json'), JSON.stringify(measurements))
}
