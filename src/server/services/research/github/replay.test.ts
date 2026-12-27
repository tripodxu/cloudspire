import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createResearchRun } from '../../../../services/research/run.js'
import { databasePath, openDatabase } from './database.js'
import { acknowledge, claimNotifications, history, recordDigest } from './digest.js'
import { hash, initialPreferences } from './domain.js'
import { example, fixtureRuntime, identity, now, release, when } from './github.fixture.js'
import { createGitHubSource, summarize } from './source.js'
import { GitHubStore } from './store.js'
import { syncSubscription } from './sync.js'
import { GitHubConnection } from './transport.js'

const prefs = { ...initialPreferences, notify: 'important' as const }
const measure = process.env.CLOUDSPIRE_GITHUB_REPLAY_BENCH === '1'

function openReplay() {
  const { runtime, state } = fixtureRuntime()
  const { signal } = new AbortController()
  let store = new GitHubStore(openDatabase(identity, true), identity)
  let connection = new GitHubConnection(identity.host, runtime)
  const { id } = store.change('follow', { action: 'follow', target: example })
  return {
    id, signal, state,
    get store() { return store },
    restart() {
      store.close()
      store = new GitHubStore(openDatabase(identity, false), identity)
      // Do not retain the process-local quota map across the simulated restart.
      connection = new GitHubConnection(identity.host, { ...runtime })
    },
    sync(limit = 24) {
      return syncSubscription({
        connection, store, subscriptionId: id, limit, signal, guard: () => signal.throwIfAborted(),
        onComplete: (cursor, sub) => recordDigest(store, sub, cursor, prefs, state.time),
      })
    },
  }
}

type Replay = ReturnType<typeof openReplay>

async function replay(check: (r: Replay) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-github-replay-'))
  const keys = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR']
  const saved = keys.map(key => process.env[key])
  let r: Replay | undefined
  try {
    for (const key of keys) process.env[key] = dir
    r = openReplay()
    await check(r)
  } finally {
    r?.store.close()
    keys.forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key]
      else process.env[key] = saved[i]
    })
    rmSync(dir, { recursive: true, force: true })
  }
}

function respond(url: URL, request: Headers, body: string, more: boolean) {
  const etag = `"${hash(body)}"`
  if (request.get('if-none-match') === etag) return new Response(null, { status: 304 })
  const headers = new Headers({ etag })
  if (more) {
    const next = new URL(url)
    next.searchParams.set('page', String(Number(url.searchParams.get('page')) + 1))
    headers.set('link', `<${next}>; rel="next"`)
  }
  return new Response(body, { headers })
}

test('a new first page aborts the watermark, but a fresh walk still reports every committed release once', () =>
  replay(async r => {
    const { id, state } = r
    let inserted = false
    state.override = (url, headers) => {
      if (!url.pathname.endsWith('/releases')) return
      const page = Number(url.searchParams.get('page'))
      const index = inserted ? page - 1 : page
      if (page === 2) inserted = true
      return respond(url, headers, JSON.stringify([release(index)]), index < 3)
    }
    expect(await r.sync()).toMatchObject({ complete: false, gaps: ['drift'] })
    expect(r.store.get(id).lastSuccess).toBeNull()
    expect(history(r.store, id)).toHaveLength(0)
    r.restart()
    expect(await r.sync()).toMatchObject({ complete: true, gaps: [] })
    expect(r.store.events(id, { kind: 'release', limit: 10 }).map(e => e.entity).sort())
      .toEqual(['release:RL_0', 'release:RL_1', 'release:RL_2', 'release:RL_3'])
    expect(history(r.store, id).map(row => row.important)).toEqual([4])
    expect(await r.sync()).toMatchObject({ complete: true, inserted: 0 })
    expect(history(r.store, id)).toHaveLength(1)
  }),
)

function makePages() {
  // Displace 2,000 of 10,000 unique ids, then repeat 1,000 on later pages.
  const ids = Array.from({ length: 10_000 }, (_, i) => i)
  for (let i = 0; i < ids.length; i += 10) {
    const opposite = ids.length - 1 - i
    ids[i] = opposite
    ids[opposite] = i
  }
  expect(ids.filter((id, i) => id !== i)).toHaveLength(2_000)
  ids.push(...ids.slice(0, 1_000))
  return Array.from({ length: 110 }, (_, i) => JSON.stringify(ids.slice(i * 100, i * 100 + 100).map(release)))
}

async function coldReplay(r: Replay) {
  const { id, state } = r
  const pages = makePages()
  const sent: number[] = []
  const failures = new Map([[14, 429], [31, 503]])
  const reset = now + 45_000
  state.override = (url, headers) => {
    if (!url.pathname.endsWith('/releases')) return
    const page = Number(url.searchParams.get('page'))
    const status = failures.get(page)
    if (status && failures.delete(page)) {
      return new Response(null, { status, headers: status === 429 ? {
        'retry-after': '30', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset / 1000),
      } : {} })
    }
    const result = respond(url, headers, pages[page - 1]!, page < pages.length)
    if (result.ok) sent.push(page)
    return result
  }
  const start = performance.now()
  const cpu = process.cpuUsage()
  const reports = [await r.sync()]
  expect(reports[0]).toMatchObject({ complete: false, gaps: ['rate'], nextAt: reset, inserted: 1_301 })
  r.restart()
  state.time = reset - 1
  expect(await r.sync()).toMatchObject({ complete: false, gaps: ['rate'], requests: 0, bytes: 0, inserted: 0 })
  expect(state.requests).toHaveLength(15)
  state.time = reset
  reports.push(await r.sync())
  expect(reports[1]).toMatchObject({ complete: false, gaps: ['network'], unchanged: 2, inserted: 1_700 })
  r.restart()
  for (let attempt = 0; attempt < 6; attempt++) {
    expect(r.store.get(id).lastSuccess).toBeNull()
    expect(history(r.store, id)).toHaveLength(0)
    const batch = await r.sync()
    reports.push(batch)
    if (batch.complete) break
    expect(batch.gaps).toEqual(['budget'])
  }
  const ms = performance.now() - start
  const cpuUs = process.cpuUsage(cpu)
  expect(reports.at(-1)).toMatchObject({ complete: true, gaps: [] })
  expect(r.store.get(id)).toMatchObject({ lastSuccess: now, lastAttempt: reset })
  expect(sent).toEqual(pages.map((_, i) => i + 1))
  const bytes = [...pages, JSON.stringify(state.repository), JSON.stringify(state.tags)]
    .reduce((sum, raw) => sum + Buffer.byteLength(raw), 0)
  const totals = {
    requests: reports.reduce((sum, report) => sum + report.requests, 0),
    bytes: reports.reduce((sum, report) => sum + report.bytes, 0),
    unchanged: reports.reduce((sum, report) => sum + report.unchanged, 0),
    received: reports.reduce((sum, report) => sum + report.received, 0),
    inserted: reports.reduce((sum, report) => sum + report.inserted, 0),
  }
  // Five resumptions include a conditional check of the original repository ID.
  expect(totals).toEqual({ requests: 125, bytes, unchanged: 11, received: 11_002, inserted: 10_002 })
  expect(state.requests).toHaveLength(totals.requests)
  const batches = reports.map(({ gaps, requests, inserted, durationMs }) => ({ gaps, requests, inserted, durationMs }))
  return { ...totals, batches, ms, cpuUs, dbBytes: statSync(databasePath(identity)).size }
}

async function conditionalReplay(r: Replay) {
  const durations: number[] = []
  const warmups = measure ? 10 : 0
  const repeats = measure ? 50 : 1
  const start = performance.now()
  const cpu = process.cpuUsage()
  for (let i = -warmups; i < repeats; i++) {
    r.state.time += 60_000
    // Allow an uninterrupted 110-page walk, plus repo, first-page check and tags.
    const batch = await r.sync(128)
    expect(batch).toMatchObject({
      complete: true, gaps: [], requests: 113, unchanged: 113, bytes: 0, inserted: 0, received: 0,
    })
    if (i >= 0) durations.push(batch.durationMs)
  }
  expect(r.store.get(r.id).lastSuccess).toBe(r.state.time)
  durations.sort((a, b) => a - b)
  const percentile = (p: number) => durations[Math.ceil(p * repeats) - 1]
  return {
    warmups, repeats, p50ms: percentile(0.5), p95ms: percentile(0.95), p99ms: percentile(0.99),
    cpuUs: process.cpuUsage(cpu), ms: performance.now() - start,
  }
}

async function checkEvidenceAndPause(r: Replay) {
  const { store, id, signal, state } = r
  const { scopeId } = identity
  const rows = store.events(id, { kind: 'release', limit: 10_000 })
  expect(rows).toHaveLength(10_000)
  const seen = new Set<number>()
  const at = Date.parse(when)
  for (const row of rows) {
    const i = Number(row.entity.slice('release:RL_'.length))
    const expected = release(i)
    if (!Number.isInteger(i) || i < 0 || i >= 10_000 || row.entity !== 'release:' + expected.node_id ||
        row.at !== at || row.text !== expected.body || row.url !== 'https://github.com/Lab/Example/releases/tag/' + expected.tag_name) {
      throw Error('Invalid release ' + row.entity)
    }
    seen.add(i)
  }
  expect(seen.size).toBe(10_000)
  const github = createGitHubSource({
    scopeId, grantId: 'replay', selected: [store.get(id, true)], reader: store, canRead: source => source === id,
  })
  const run = createResearchRun({ scopeId, signal, selection: { version: 1, github: true }, sources: { github } })
  for (let i = 0; i < rows.length; i += 100) {
    const { ref, quote } = summarize(scopeId, rows[i]!)
    expect(await run.resolve('github', ref)).toMatchObject({ status: 'verified', quote })
  }
  const requests = state.requests.length
  store.change('pause', { action: 'pause', subscriptionId: id })
  const changes = store.db.query('SELECT total_changes() AS n')
  const before = changes.get()
  await expect(r.sync()).rejects.toThrow('revoked')
  expect(() => store.events(id, { limit: 1 })).toThrow()
  expect(await run.resolve('github', summarize(scopeId, rows[0]!).ref)).toEqual({ status: 'unavailable' })
  expect(state.requests).toHaveLength(requests)
  expect(state.credentials).toBe(0)
  expect(changes.get()).toEqual(before)
  expect(run.usage()).toEqual({ modelCalls: 0, modelTokens: 0, contextTokens: 0, reservedTokens: 0 })
}

test('110 pages of equal-timestamp releases survive persistent throttling, restarts and lost notification ACK', () =>
  replay(async r => {
    const cpu = process.cpuUsage()
    const initialRss = process.memoryUsage().rss
    const cold = await coldReplay(r)
    const hot = await conditionalReplay(r)
    const { id, state } = r
    const claimStart = performance.now()
    const digests = history(r.store, id)
    expect(digests).toHaveLength(1)
    expect(digests[0]).toMatchObject({ count: 10_002, important: 10_000, incomplete: true, delivery: 'pending' })
    expect(digests[0]!.ids).toHaveLength(24)
    const claim = () => claimNotifications(r.store, prefs, state.time, now)
    expect(claim()).toEqual([{ id: digests[0]!.id, count: 10_002 }])
    r.restart()
    expect(history(r.store, id)[0]!.delivery).toBe('unconfirmed')
    expect(claim()).toHaveLength(0)
    acknowledge(r.store, digests[0]!.id)
    expect(history(r.store, id)[0]!.delivery).toBe('accepted')
    expect(claim()).toHaveLength(0)
    const notificationMs = performance.now() - claimStart
    const evidenceStart = performance.now()
    await checkEvidenceAndPause(r)
    if (measure) console.log(JSON.stringify({
      cold, hot, notificationMs, evidenceAndPauseMs: performance.now() - evidenceStart,
      requests: state.requests.length, dbBytes: statSync(databasePath(identity)).size,
      cpuUs: process.cpuUsage(cpu), peakRssKiB: process.resourceUsage().maxRSS,
      rssDeltaBytes: process.memoryUsage().rss - initialRss,
    }))
  }), measure ? 360_000 : 60_000,
)
