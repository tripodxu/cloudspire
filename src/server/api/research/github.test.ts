import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../scripts/pr/test-environment.js'
import type { EvidenceRef, ResearchSource } from '../../../shared/research.js'
import { databasePath } from '../../services/research/github/database.js'
import { initialPreferences } from '../../services/research/github/domain.js'
import { commit, example, fixtureRuntime, head, identity, release } from '../../services/research/github/github.fixture.js'
import { GitHubHost } from '../../services/research/github/host.js'
import type { Register } from '../../services/research/github/session.js'
import type { CommitHistory, ConnectionState, ControlState, Detail, Feed, Job, Subscription } from '../../services/research/github/types.js'
import { handleGitHubApi, handleGitHubToolApi } from './github.js'

const desktop = 'synthetic-renderer-only'
const base = 'http://127.0.0.1:4242/api/research/'
const sessionId = 'session-05'
const limits = { maxModelCalls: 6, maxModelTokens: 524_288, maxContextTokens: 262_144 }
const local = { requestKind: 'local-trusted' as const }
const headers = { Origin: 'file://', Authorization: 'Bearer ' + desktop, 'Content-Type': 'application/json' }
const uuid = () => crypto.randomUUID()
let home: string
let saved: NodeJS.ProcessEnv
const teardown: AbortController[] = []

beforeEach(() => {
  saved = { ...process.env }
  home = mkdtempSync(join(tmpdir(), 'cs-github-api-'))
  const sandbox = createSandboxedTestEnvironment(home, { CLOUDSPIRE_LOCAL_ACCESS_TOKEN: desktop })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, sandbox)
})

afterEach(() => {
  for (const c of teardown.splice(0)) c.abort()
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, saved)
  removeTestSandbox(home, 'github-api')
})

async function read<T>(response: Promise<Response> | Response, status = 200): Promise<T> {
  const result = await response
  expect(result.status).toBe(status)
  expect(result.headers.get('cache-control')).toInclude('no-store')
  return result.json() as Promise<T>
}

function fixture() {
  const { state, runtime } = fixtureRuntime()
  const actions: Parameters<Register>[0][] = []
  const project = { valid: true, reads: 0 }
  const model = { sessions: 0, approval: false, closed: false, turn: new AbortController() }
  const host = new GitHubHost({
    runtime,
    async project() {
      project.reads++
      return { scopeId: identity.scopeId, current: () => project.valid }
    },
    register(action) { actions.push(action); return () => {} },
    bridge: {
      async openGitHubAgent(_session, signal) {
        model.sessions++
        signal.addEventListener('abort', () => { model.closed = true })
        return { sessionId: 'side-github-test', workDir: home, runtimeProviderId: 'mock', runtimeModelId: 'fixture' }
      },
      consumeGitHubApproval() {
        const ok = model.approval
        model.approval = false
        return ok && model.turn.signal
      },
    },
  })
  const control = new AbortController()
  teardown.push(control)
  let revision = 'off'
  let epoch = ''
  let stream: ReadableStreamDefaultReader<Uint8Array>
  const scope = () => ({ sessionId, revision, epoch })
  const route = (path: string, data?: unknown, init: RequestInit = {}, kind: Parameters<typeof handleGitHubApi>[3] = local) => {
    const url = new URL(path, base)
    const req = new Request(url, {
      method: data === undefined ? 'GET' : 'POST', headers, body: data === undefined ? undefined : JSON.stringify(data),
      ...init,
    })
    return handleGitHubApi(req, url, url.pathname.split('/').filter(Boolean), kind, host)
  }
  const tool = (input: unknown, caller = 'side-github-test') => handleGitHubToolApi(new Request(base + 'github/tool', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, requestId: uuid() }),
  }), caller, host)
  const call = (path: string, data?: unknown) => route('github/' + path + '?' + new URLSearchParams(scope()), data)
  const select = (value: boolean, expectedRevision = revision, requestId: string = uuid()) => route('selection/' + sessionId,
    { module: 'github', value, expectedRevision, requestId }, { method: 'PATCH' })
  const network: { requests: number; bytes: number }[] = []
  const next = async () => {
    for (;;) {
      const row = await stream.read()
      const message = JSON.parse(new TextDecoder().decode(row.value))
      if (message.type === 'network') network.push(message.usage)
      else return message as { type: string; ids?: string[]; count?: number }
    }
  }
  const enable = async () => {
    const current = await read<ControlState>(select(true, host.state(sessionId).revision))
    expect(current.selection).toEqual({ version: 1, memory: 'standard', github: true, papers: false, insights: false, brainstorm: false })
    revision = current.revision
    epoch = current.access!.epoch
    const value = await route('selection/' + sessionId + '/watch?revision=' + revision, undefined, { signal: control.signal })
    stream = value.body!.getReader()
    expect(await next()).toEqual({ type: 'ready' })
    expect(state.requests).toHaveLength(0)
  }
  const connect = async (mode: 'offline' | 'private' | 'public' = 'public') => {
    state.private = mode === 'private'
    const info = await read<ConnectionState>(call('access', { host: 'github.com', mode, requestId: uuid() }))
    epoch = info.epoch
    return info
  }
  const follow = async (target: unknown = example) => {
    const { id } = await read<{ id: string }>(call('subscriptions', { requestId: uuid(), change: { action: 'follow', target } }))
    expect((await next()).type).toBe('changed')
    return id
  }
  const sync = async (subscriptionId: string) => {
    const requestId = uuid()
    const job = await read<Job>(call('sync', { requestId, subscriptionId }), 202)
    const done = await host.session(scope()).wait(job.id)
    expect(done.status).toBe('done')
    return done
  }
  return { scope, network, model, host, project, control, state, actions, call, route, select, next, enable, connect, follow, sync, tool }
}

test('packaged Electron omits Origin on authenticated desktop fetch, never grant a generic originless request', async () => {
  const f = fixture()
  const path = 'selection/' + sessionId
  const packet = {
    'Content-Type': 'application/json', Authorization: headers.Authorization,
    'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty',
    'User-Agent': 'Mozilla/5.0 Cloudspire/1.0 Electron/42.7.0 Safari/537.36',
  }
  const input = { module: 'github', expectedRevision: 'off', value: true, requestId: uuid() }
  const malformed: Record<string, string>[] = [
    { Authorization: '' }, { Origin: 'null' }, { Origin: 'https://untrusted.invalid' },
    { 'Sec-Fetch-Mode': 'navigate' }, { 'Sec-Fetch-Dest': 'document' }, { 'Sec-Fetch-Site': 'same-origin' },
    { 'User-Agent': 'Bun' },
  ]
  for (const bad of malformed) {
    await read(f.route(path, input, { method: 'PATCH', headers: { ...packet, ...bad } }), 403)
  }
  await read(f.route('http://example.invalid/api/research/' + path, undefined, { headers: packet }), 403)
  await read(f.route(path, undefined, { headers: { Authorization: headers.Authorization } }), 403)
  expect(f.project.reads).toBe(0)
  await read(f.route(path, undefined, { headers: packet }))
  const enabled = await read<ControlState>(f.route(path, input, { method: 'PATCH', headers: packet }))
  expect(enabled.selection.github).toBeTrue()
  await read(f.route(path, { ...input, value: false, expectedRevision: enabled.revision, requestId: uuid() },
    { method: 'PATCH', headers: packet }))
  expect(f.state.credentials).toBe(0)
})

test('control plane requires an explicit single desktop intent; no grants, DB, prompts or I/O on the disabled path', async () => {
  const f = fixture()
  const path = 'selection/' + sessionId
  const input = { module: 'github', expectedRevision: 'off', value: true, requestId: 'repeat' }
  const patch = { method: 'PATCH' }
  const idle = await read<ControlState>(f.route(path))
  expect(idle.selection.github).toBeFalse()
  for (const kind of ['remote-desktop', 'internal-sdk', 'h5-browser'] as const) {
    await read(f.route(path, input, patch, { requestKind: kind }), 403)
  }
  for (const bad of [{ Origin: 'http://untrusted.invalid' }, { Origin: '' }, { Authorization: '' }]) {
    await read(f.route(path, input, { ...patch, headers: { ...headers, ...bad } }), 403)
  }
  for (const bad of [{ value: 1 }, { module: 'memory' }, { papers: true }, { version: 2 }]) {
    await read(f.route(path, { ...input, ...bad }, patch), 400)
  }
  await read(f.route(path, { ...input, module: 'x'.repeat(40_000) }, patch), 413)
  await read(f.route('github/subscriptions?sessionId=session-05&revision=off&epoch=expired'), 404)
  expect([f.model.sessions, f.project.reads, f.actions.length, f.state.requests.length, f.state.credentials]).toEqual([0, 0, 0, 0, 0])
  expect(existsSync(databasePath(identity))).toBeFalse()
  const chosen = await read<ControlState>(f.route(path, input, patch))
  expect(await read<ControlState>(f.route(path, input, patch))).toEqual(chosen)
  await read(f.route(path, { ...input, value: false }, patch), 409)
  await read(f.select(false, 'off'), 409)
  await read(f.select(false, chosen.revision))
  await read(f.route(path, input, patch), 409)
  expect(f.host.state(sessionId).selection.github).toBeFalse()
  expect(existsSync(databasePath(identity))).toBeFalse()
})

test('commit history preserves real merge edges, keeps handles local and pages the pinned branch without touching evidence', async () => {
  const f = fixture()
  await f.enable()
  const id = await f.follow({ kind: 'branch', value: example.value, detail: 'feature/ice' })
  const online = { subscriptionId: id, online: true, page: 1, generation: 0 }
  await read(f.call('history', online), 403)
  expect(f.state.requests).toHaveLength(0)
  await f.connect()
  const branch = 'b'.repeat(40)
  const parent = 'c'.repeat(40)
  const base = 'd'.repeat(40)
  const merge = { ...commit, parents: [{ sha: branch }, { sha: parent }], author: { node_id: 'U1', login: 'contributor' } }
  const rows = [
    merge, { ...commit, sha: branch, parents: [{ sha: base }] }, { ...commit, sha: parent, parents: [{ sha: base }] },
    { ...commit, sha: base, parents: [] },
  ]
  f.state.override = url => {
    if (!url.pathname.endsWith('/commits')) return
    if (url.searchParams.get('per_page') === '1') return Response.json([merge])
    if (url.searchParams.get('per_page') === '40') {
      if (url.searchParams.get('page') === '2') return Response.json(rows.slice(2))
      url.searchParams.set('page', '2')
      return Response.json(rows.slice(0, 2), { headers: { link: '<' + url + '>; rel="next"' } })
    }
    return Response.json(rows.slice(0, 2))
  }
  await f.sync(id)
  const { subscriptions } = await read<{ subscriptions: Subscription[] }>(f.call('subscriptions'))
  const before = subscriptions[0]!
  const input = { ...online, generation: before.generation }
  const localQuery = { ...input, online: false }
  const requestCount = f.state.requests.length
  const cached = await read<CommitHistory>(f.call('history', localQuery))
  expect(cached.commits.find(row => row.sha === head)).toMatchObject({ login: 'contributor', parents: [branch, parent] })
  expect(cached.commits.map(row => row.sha).sort()).toEqual([head, branch])
  expect(f.state.requests).toHaveLength(requestCount)
  const feed = await read<Feed>(f.call('events', { subscriptionId: id, kind: 'commit' }))
  expect(JSON.stringify(feed)).not.toContain('contributor')
  expect(JSON.stringify(feed)).not.toContain('parents')
  await read(f.call('history', online), 409)
  await read(f.call('history', { ...input, repo: 'lab/other' }), 400)
  await read(f.call('history', { ...input, head: branch }), 400)
  await read(f.call('history', { ...input, page: 2 }), 400)
  const page1 = await read<CommitHistory>(f.call('history', input))
  expect(page1).toMatchObject({ head, more: true, incomplete: false })
  expect(page1.commits.map(row => row.sha)).toEqual([head, branch])
  const page2 = await read<CommitHistory>(f.call('history', { ...input, page: 2, head: page1.head }))
  expect(page2.commits.map(row => row.parents)).toEqual([[base], []])
  expect(page2.more).toBe(false)
  expect(f.state.requests.at(-1)?.path).toContain('sha=' + head)
  expect(f.state.requests.at(-1)?.path).toContain('page=2')
  await read(f.call('history', { ...input, page: 2, head: parent }), 409)
  expect(await read(f.call('history', localQuery))).toEqual(cached)
  expect(await read(f.call('subscriptions'))).toEqual({ subscriptions: [before] })
  await f.connect('offline')
  expect(await read(f.call('history', localQuery))).toEqual(cached)
  await read(f.call('history', input), 403)
  await read(f.call('subscriptions', { requestId: uuid(), change: { action: 'pause', subscriptionId: id } }))
  await read(f.call('history', localQuery), 404)
})

test('a poll deadline only pauses its own source in a batch and is recoverable from the watchlist', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  const first = await f.follow()
  const second = await f.follow({ kind: 'issue', value: example.value, detail: '8' })
  f.state.override = url => url.pathname.endsWith('/releases')
    ? Response.json(f.state.releases, { headers: { 'x-poll-interval': '80' } }) : undefined
  await f.sync(first)
  f.state.time += 1000
  await f.sync(second)
  const started = await read<Job>(f.call('sync', { requestId: uuid() }), 202)
  const { reports } = await f.host.session(f.scope()).wait(started.id)
  const nextAt = f.state.time + 79_000
  expect(reports[0]).toMatchObject({ subscriptionId: first, gaps: ['poll'], nextAt })
  expect(reports[1]).toMatchObject({ subscriptionId: second, complete: true })
  expect(await read(f.call('subscriptions'))).toMatchObject({
    subscriptions: [{ id: first, gaps: ['poll'], nextAt }, { id: second, gaps: [] }],
  })
  expect(f.state.credentials).toBe(0)
})

test('history propagates a sanitized deadline, local reads continue, and expiration permits an explicit retry', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  const subscriptionId = await f.follow({ kind: 'repository', value: example.value })
  await f.sync(subscriptionId)
  const { subscriptions } = await read<{ subscriptions: Subscription[] }>(f.call('subscriptions'))
  const query = { subscriptionId, generation: subscriptions[0]!.generation, page: 1, online: true }
  const retryAt = f.state.time + 95_000
  f.state.override = () => Response.json({ message: 'sensitive remote body' }, { status: 429, headers: { 'retry-after': '95' } })
  const before = f.state.requests.length
  for (let attempt = 0; attempt < 2; attempt++) {
    const error = await read(f.call('history', query), 429)
    expect(error).toMatchObject({ error: 'RATE_LIMIT', retryAt })
    expect(JSON.stringify(error)).not.toContain('sensitive')
  }
  expect(await read(f.call('subscriptions'))).toMatchObject({ retryAt })
  const local = await read<CommitHistory>(f.call('history', { ...query, online: false }))
  expect(local.commits[0]?.sha).toBe(head)
  expect(f.state.requests).toHaveLength(before + 1)
  expect(f.state.credentials).toBe(0)
  f.state.time = retryAt
  expect(await read(f.call('subscriptions'))).not.toHaveProperty('retryAt')
  f.state.override = () => new Response(null, { status: 404 })
  expect(await read(f.call('history', query), 503)).toMatchObject({ error: 'GITHUB_MISSING' })
  f.state.override = () => new Response(null, { status: 403 })
  expect(await read(f.call('history', query), 503)).toMatchObject({ error: 'GITHUB_DENIED' })
  f.state.override = undefined
  expect(await read(f.call('history', query))).toMatchObject({ head })
})

test('even cached private commit history checks the current login before disclosing data', async () => {
  const f = fixture()
  await f.enable()
  await f.connect('private')
  const subscriptionId = await f.follow({ kind: 'repository', value: example.value })
  await f.sync(subscriptionId)
  const { subscriptions } = await read<{ subscriptions: Subscription[] }>(f.call('subscriptions'))
  const query = { subscriptionId, generation: subscriptions[0]!.generation, page: 1, online: false }
  const local = await read<CommitHistory>(f.call('history', query))
  expect(local.commits[0]?.sha).toBe(head)
  const online = await read<CommitHistory>(f.call('history', { ...query, online: true }))
  expect(online.commits).toEqual(local.commits)
  expect(f.state.requests.every(request => request.auth)).toBeTrue()
  const count = f.state.requests.length
  f.state.token = 'different-account'
  const error = await read(f.call('history', query), 503)
  expect(JSON.stringify(error)).not.toContain(head)
  expect(f.state.requests.length).toBe(count)
  expect(f.host.state(sessionId).selection.github).toBeFalse()
})

test('offline follows, bounded refresh, evidence, changes, history, recommendations and disposal share one scope', async () => {
  const f = fixture()
  await f.enable()
  const id = await f.follow()
  const old = f.scope()
  await read(f.call('sync', { requestId: uuid() }), 403)
  await read(f.call('preferences', { requestId: uuid(), preferences: { ...initialPreferences, auto: 'daily' } }), 403)
  expect(f.state.requests).toHaveLength(0)
  expect(f.actions).toHaveLength(0)
  await f.connect()
  expect(() => f.host.session(old)).toThrow()
  const job = await f.sync(id)
  expect(job.reports[0]).toMatchObject({ complete: true, requests: 3, inserted: 3 })
  expect(await read<Job>(f.call('jobs/' + job.id))).toEqual(job)
  expect(await read<Job>(f.call('sync', { requestId: job.id, subscriptionId: id }), 202)).toEqual(job)
  expect(f.state.requests).toHaveLength(3)
  expect((await f.next()).type).toBe('changed')
  const { events } = await read<Feed>(f.call('events'))
  const ref = events.find(e => e.kind === 'release')!.ref
  expect(await read(f.call('resolve', { ref }))).toMatchObject({ status: 'verified', quote: release(1).body, url: 'https://github.com/Lab/Example/releases/tag/v1.1.0' })
  expect(await read<{ status: string }>(f.call('resolve', { ref: { ...ref, digest: '1'.repeat(64) } }))).toEqual({ status: 'stale' })
  const query = { sourceIds: [id], query: '📚 原文', limit: 4 }
  const results = await read<{ page: { refs: EvidenceRef[] } }>(f.call('search', query))
  expect(results.page.refs[0]?.unitId).toBe(ref.unitId)
  const detail = await read<Detail>(f.call('detail', { subscriptionId: id }))
  expect(detail.trend.stats?.stars).toBe(127)
  const history = await read<Feed>(f.call('brief', { subscriptionId: id, period: detail.briefs[0]!.period }))
  expect(history.events.some(row => row.id === ref.unitId)).toBeTrue()
  expect(await read(f.call('recommend', { query: 'retrieval', sourceIds: [id] }))).toMatchObject({ sampled: 3 })
  let held: Required<ResearchSource> | undefined
  await f.host.withSource(f.scope(), [id], f.control.signal, async (grant, lifetime) => {
    held = grant.source
    expect((await grant.source.search(query, lifetime)).refs).toHaveLength(1)
  })
  await expect(held!.search(query, f.control.signal)).rejects.toThrow()
  f.state.releases.unshift(release(2))
  await f.sync(id)
  const releases = await read<Feed>(f.call('events', { subscriptionId: id, kind: 'release' }))
  expect(releases.events).toHaveLength(2)
  const [a, b] = releases.events
  expect(await read(f.call('compare', { subscriptionId: id, left: a!.id, right: b!.id }))).toMatchObject({ truncated: false })
  await read(f.call('subscriptions', { requestId: uuid(), change: { action: 'pause', subscriptionId: id } }))
  await read(f.call('resolve', { ref }), 404)
  const disabled = await read<ControlState>(f.select(false))
  expect(disabled.selection.github).toBeFalse()
  await read(f.call('events'), 404)
  expect(f.state.credentials + f.model.sessions).toBe(0)
})

test('native schedule sends one count during allowed hours, no model; pause and lost renderer stop work', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  const id = await f.follow()
  const preferences = { ...initialPreferences, auto: 'weekly', digest: 'weekly', notify: 'important', quietStart: 10, quietEnd: 14 }
  await read(f.call('preferences', { requestId: uuid(), preferences }))
  expect(f.actions.map(a => a.schedule.expression)).toEqual(['0 9 * * 1', '0 14 * * *'])
  const [collect, quiet] = f.actions
  await collect!.execute(collect!.signal, f.state.time)
  expect(await f.next()).toMatchObject({ type: 'changed' })
  f.state.time += 2 * 3_600_000
  await quiet!.execute(quiet!.signal, f.state.time)
  const notice = await f.next()
  expect(notice).toMatchObject({ type: 'notify', count: 3 })
  expect(JSON.stringify(notice)).not.toInclude('Example')
  await read(f.call('ack', { ids: notice.ids }))
  await quiet!.execute(quiet!.signal, f.state.time)
  const detail = await read<Detail>(f.call('detail', { subscriptionId: id }))
  expect(detail.briefs[0]).toMatchObject({ delivery: 'accepted', period: '2026-11-16/7' })
  await read(f.call('subscriptions', { requestId: uuid(), change: { action: 'pause', subscriptionId: id } }))
  expect(await f.next()).toMatchObject({ type: 'changed' })
  await collect!.execute(collect!.signal, f.state.time)
  expect(f.state.requests).toHaveLength(3)
  expect(f.model.sessions).toBe(0)
  f.control.abort()
  expect(collect!.signal.aborted).toBeTrue()
  expect(quiet!.signal.aborted).toBeTrue()
  expect(f.host.state(sessionId).selection.github).toBeFalse()
  await collect!.execute(collect!.signal, f.state.time)
  expect(f.state.requests).toHaveLength(3)
})

test('private account switch, project switch and process credential rotation invalidate all capabilities', async () => {
  const f = fixture()
  await f.enable()
  const pub = await f.follow()
  await f.connect('private')
  expect(await read<{ subscriptions: Subscription[] }>(f.call('subscriptions'))).toEqual({ subscriptions: [] })
  const id = await f.follow()
  expect(id).not.toBe(pub)
  await f.sync(id)
  expect((await read<Feed>(f.call('events'))).events.length).toBe(3)
  const sent = f.state.requests.length
  f.state.token = 'other-fixture'
  const result = await read(f.call('events'), 503)
  expect(JSON.stringify(result)).not.toInclude('fixture')
  expect(f.state.requests.length).toBe(sent)
  expect(f.host.state(sessionId).selection.github).toBeFalse()
  const g = fixture()
  await g.enable()
  expect((await read<{ subscriptions: Subscription[] }>(g.call('subscriptions'))).subscriptions.map(s => s.id)).toEqual([pub])
  g.project.valid = false
  await read(g.call('subscriptions'), 404)
  expect(g.host.state(sessionId).selection.github).toBeFalse()
  const other = fixture()
  await other.enable()
  process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN = 'rotated'
  expect(other.host.state(sessionId).selection.github).toBeFalse()
})

test('a source trace consumes one approval, respects its selected IDs, and remains offline by default', async () => {
  const f = fixture()
  await f.enable()
  const id = await f.follow({ kind: 'file', value: 'lab/example', detail: 'src/api.ts' })
  const other = await f.follow({ kind: 'repository', value: 'lab/example' })
  await f.connect()
  await f.sync(id)
  expect((await f.next()).type).toBe('changed')
  await read(f.call('agent', { action: 'open', sourceIds: [id], privateConsent: false, confirmModel: true, limits }))
  f.model.approval = true
  const { subscriptions: [sub] } = await read<{ subscriptions: Subscription[] }>(f.tool({ action: 'list' }))
  const request = { action: 'trace', subscriptionId: id, generation: sub!.generation, head: sub!.head }
  const count = f.state.requests.length
  await read(f.tool(request), 403)
  f.model.approval = true
  await read(f.tool({ ...request, subscriptionId: other }), 404)
  f.model.approval = true
  await read(f.tool({ ...request, path: 'README.md' }), 400)
  f.model.approval = true
  expect(await read(f.tool(request))).toMatchObject({ status: 'ok', head: sub!.head, source: {
    status: 'located', path: 'src/api.ts', anchors: [expect.objectContaining({ line: 1, text: 'file on ' + sub!.head })],
  } })
  await read(f.tool(request), 403)
  expect(f.state.requests).toHaveLength(count)
})

test('agent has an explicit, single-use approval AND a selected set; cannot switch features, scopes or collect after exit', async () => {
  const f = fixture()
  await f.enable()
  const id = await f.follow()
  const unrelated = await f.follow({ kind: 'topic', value: 'retrieval' })
  await f.connect()
  await f.sync(id)
  expect((await f.next()).type).toBe('changed')
  await read(f.tool({ action: 'list' }), 404)
  const data = { action: 'open', sourceIds: [id], privateConsent: false }
  await read(f.call('agent', data), 400)
  expect(f.model.sessions).toBe(0)
  await read(f.call('agent', { ...data, confirmModel: true, limits }))
  await read(f.tool({ action: 'list' }), 403)
  await read(f.tool({ action: 'select', github: true }), 400)
  f.model.approval = true
  const selected = await read<{ subscriptions: Subscription[] }>(f.tool({ action: 'list' }))
  expect(selected.subscriptions.map(s => s.id)).toEqual([id])
  await read(f.tool({ action: 'list' }), 403)
  f.model.approval = true
  await read(f.tool({ action: 'sync', subscriptionId: unrelated }), 404)
  f.model.approval = true
  const analysis = await read<Feed>(f.tool({ action: 'analyze' }))
  expect(analysis.events).toHaveLength(1)
  expect(analysis.events[0]!.ref.unitId).toBe(analysis.events[0]!.id)
  await read(f.call('agent', { action: 'close', expectedSessionId: 'stale-review' }), 404)
  expect(f.model.closed).toBeFalse()
  await read(f.call('agent', { action: 'close', expectedSessionId: 'side-github-test' }))
  expect(f.model.closed).toBeTrue()
  expect(await f.next()).toEqual({ type: 'agentClosed', sessionId: 'side-github-test' })
  f.model.approval = true
  await read(f.tool({ action: 'list' }), 404)
})

test('explicit review budget is shared by concurrent sends and retries, never by ordinary collection', async () => {
  const f = fixture()
  await f.enable()
  const id = await f.follow()
  const open = { action: 'open', sourceIds: [id], confirmModel: true, privateConsent: false }
  for (const invalid of [
    undefined, {}, { ...limits, maxContextTokens: 0 }, { ...limits, maxModelCalls: 0 },
    { ...limits, maxModelTokens: 0 }, { ...limits, maxModelCalls: 500 },
  ]) await read(f.call('agent', { ...open, limits: invalid }), 400)
  expect(f.model.sessions).toBe(0)
  const consent = { ...limits, maxModelCalls: 2 }
  await read(f.call('agent', { ...open, limits: consent }))
  const who = 'side-github-test'
  const signal = f.model.turn.signal
  const size = { inputBytes: 5000, maxOutput: 4096 }
  const admit = () => f.host.admit(who, signal, size)
  const results = await Promise.allSettled([admit(), admit(), admit()])
  expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(2)
  const session = f.host.session(f.scope())
  const meter = session.agent!.budget.meter(who)
  expect(meter).toMatchObject({ calls: 2, context: 12_048, tokens: 20_240, denied: true })
  await expect(admit()).rejects.toThrow()
  expect(f.state.requests).toHaveLength(0)
  await read(f.call('agent', { action: 'close' }))
  await expect(admit()).rejects.toThrow()
})

test('recheck the selected private account before a model retry with no tool calls', async () => {
  const f = fixture()
  await f.enable()
  await f.connect('private')
  const id = await f.follow()
  await f.sync(id)
  await read(f.call('agent', { action: 'open', sourceIds: [id], confirmModel: true, privateConsent: true, limits }))
  const budget = f.host.session(f.scope()).agent!.budget
  const who = 'side-github-test'
  const send = () => f.host.admit(who, f.model.turn.signal, { inputBytes: 500, maxOutput: 100 })
  await send()
  const requests = f.state.requests.length
  f.state.token = 'rotated'
  await expect(send()).rejects.toThrow()
  expect(f.model.closed).toBeTrue()
  expect(budget.meter(who).calls).toBe(1)
  expect(f.state.requests).toHaveLength(requests)
})

test('stopping an approved tool during its fetch prevents a second page or a late watermark', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  const id = await f.follow()
  await read(f.call('agent', { action: 'open', sourceIds: [id], confirmModel: true, limits, privateConsent: false }))
  const slow = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  f.state.override = async () => { started.resolve(); await slow.promise; return undefined }
  f.model.approval = true
  const call = f.tool({ action: 'sync', subscriptionId: id })
  await started.promise
  f.model.turn.abort()
  slow.resolve()
  expect((await call).ok).toBeFalse()
  expect(f.state.requests).toHaveLength(1)
  expect((await read<Detail>(f.call('detail', { subscriptionId: id }))).subscription.lastSuccess).toBeNull()
})

for (const action of ['pause', 'unfollow']) {
  test('an agent-approved ' + action + ' closes private review before another turn can reuse evidence', async () => {
    const f = fixture()
    await f.enable()
    await f.connect('private')
    const id = await f.follow()
    await f.sync(id)
    await read(f.call('agent', { action: 'open', sourceIds: [id], confirmModel: true, limits, privateConsent: true }))
    f.model.approval = true
    await read(f.tool({ action, subscriptionId: id }))
    expect(f.model.closed).toBeTrue()
    f.model.approval = true
    await read(f.tool({ action: 'list' }), 404)
  })
}

test('private list skips paused repos, and revoked projects can be removed without re-reading them', async () => {
  const f = fixture()
  await f.enable()
  await f.connect('private')
  const id = await f.follow()
  await f.sync(id)
  const change = (action: string) => read(f.call('subscriptions', { change: { action, subscriptionId: id }, requestId: uuid() }))
  await change('pause')
  const before = f.state.requests.length
  const paused = await read<{ subscriptions: Subscription[] }>(f.call('subscriptions'))
  expect(f.state.requests.length).toBe(before)
  expect(paused.subscriptions[0]).toMatchObject({ active: false, repo: null, head: null, repoId: null, lastSuccess: null })
  await change('resume')
  f.state.override = url => url.pathname === '/graphql' ? Response.json({ errors: [{ type: 'NOT_FOUND' }] }) : undefined
  await read(f.call('events', { subscriptionId: id }), 503)
  expect(f.host.state(sessionId).selection.github).toBeFalse()
  const next = fixture()
  await next.enable()
  await next.connect('private')
  const list = await read<{ subscriptions: Subscription[] }>(next.call('subscriptions'))
  expect(list.subscriptions[0]).toMatchObject({ frozen: true, repo: null, head: null, repoId: null })
  expect(next.state.requests.map(r => r.path)).toEqual(['/user'])
  await read(next.call('subscriptions', { requestId: uuid(), change: { action: 'unfollow', subscriptionId: id } }))
  expect(await read<{ subscriptions: Subscription[] }>(next.call('subscriptions'))).toEqual({ subscriptions: [] })
})

test('batch private membership by stable repo ID and count access checks in the connection total', async () => {
  const f = fixture()
  await f.enable()
  const info = await f.connect('private')
  expect(info.network?.requests).toBe(1)
  const first = await f.follow()
  const second = await f.follow({ ...example, value: 'lab/other' })
  await f.sync(first)
  expect((await f.next()).type).toBe('changed')
  const one = { id: 'R_35', nameWithOwner: 'Lab/Example', isPrivate: true }
  const two = { id: 'R_42', nameWithOwner: 'Lab/Other', isPrivate: true }
  Object.assign(f.state.repository, { node_id: two.id, full_name: two.nameWithOwner })
  const batches: string[][] = []
  let revoked = false
  f.state.override = (url, _, init) => {
    if (url.pathname !== '/graphql') return
    const { ids, repo } = JSON.parse(String(init.body)).variables as { ids?: string[]; repo?: string }
    const viewer = { id: f.state.viewer }
    if (!ids) return Response.json({ data: { viewer, repository: repo?.toLowerCase() === 'other' ? two : one } })
    batches.push(ids)
    const nodes = ids.map(id => id === one.id ? one : revoked ? null : two)
    return Response.json({ data: { viewer, nodes } })
  }
  await f.sync(second)
  expect((await f.next()).type).toBe('changed')
  const before = f.state.requests.length
  expect(f.network.at(-1)?.requests).toBe(before)
  const result = await read<{ subscriptions: Subscription[] }>(f.call('subscriptions'))
  expect(result.subscriptions).toHaveLength(2)
  expect(f.state.requests).toHaveLength(before + 1)
  expect(batches.map(ids => ids.sort())).toEqual([[one.id, two.id]])
  const usage = f.host.session(f.scope()).state().network!
  expect(usage.requests).toBe(before + 1)
  expect(usage.bytes).toBeGreaterThan(f.network.at(-1)!.bytes)
  revoked = true
  await read(f.call('subscriptions'), 503)
  expect(f.host.state(sessionId).selection.github).toBeFalse()
  const next = fixture()
  await next.enable()
  await next.connect('private')
  const list = await read<{ subscriptions: Subscription[] }>(next.call('subscriptions'))
  expect(list.subscriptions.find(s => s.id === second)).toMatchObject({ frozen: true, repo: null, repoId: null })
  expect(list.subscriptions.find(s => s.id === first)).toMatchObject({ frozen: false, repoId: one.id })
})

test('source capability is revalidated on every read even across awaits in another module', async () => {
  const f = fixture()
  await f.enable()
  await f.connect('private')
  const id = await f.follow()
  await f.sync(id)
  const query = { query: 'Alpha', sourceIds: [id], limit: 2 }
  let leaked = false
  const use = f.host.withSource(f.scope(), [id], f.control.signal, async (grant, signal) => {
    const ref = (await grant.source.search(query, signal)).refs[0]!
    expect(ref).toBeDefined()
    const { kind, scopeId, sourceId, unitId, revision } = ref
    const key = { kind, scopeId, sourceId, unitId, revision }
    expect((await grant.source.readUnit(key, signal))?.text).toInclude('Alpha')
    f.state.token = 'other-fixture'
    const unit = await grant.source.readUnit(key, signal)
    leaked = !!unit
  })
  await expect(use).rejects.toThrow()
  expect(leaked).toBeFalse()
  expect(f.host.state(sessionId).selection.github).toBeFalse()
})

test('quiet period release rechecks private permissions before claiming an alert', async () => {
  const f = fixture()
  await f.enable()
  await f.connect('private')
  const id = await f.follow()
  const preferences = { ...initialPreferences, notify: 'all', quietStart: 10, quietEnd: 14 }
  await read(f.call('preferences', { requestId: uuid(), preferences }))
  await f.sync(id)
  expect((await f.next()).type).toBe('changed')
  f.state.time += 2 * 3_600_000
  f.state.override = () => Response.json({ errors: [{ type: 'NOT_FOUND' }] })
  const quiet = f.actions[0]!
  await quiet.execute(quiet.signal, f.state.time).catch(() => {})
  expect((await f.next()).type).toBe('revoked')
  expect(f.host.state(sessionId).selection.github).toBeFalse()
})

test('changing the brief period does not drop an alert queued during ongoing quiet hours', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  const id = await f.follow()
  const preferences = { ...initialPreferences, notify: 'all', quietStart: 10, quietEnd: 14 }
  await read(f.call('preferences', { requestId: uuid(), preferences }))
  await f.sync(id)
  expect((await f.next()).type).toBe('changed')
  f.state.time += 3_600_000
  await read(f.call('preferences', { requestId: uuid(), preferences: { ...preferences, digest: 'weekly' } }))
  f.state.time += 3_600_000
  const quiet = f.actions.at(-1)!
  await quiet.execute(quiet.signal, f.state.time)
  const detail = await read<Detail>(f.call('detail', { subscriptionId: id }))
  expect(detail.briefs[0]!.delivery).toBe('unconfirmed')
  expect(await f.next()).toMatchObject({ type: 'notify', count: 3 })
})

test('pause takes effect while a private quiet-hours release is waiting for its access check', async () => {
  const f = fixture()
  await f.enable()
  await f.connect('private')
  const id = await f.follow()
  const preferences = { ...initialPreferences, notify: 'all', quietStart: 10, quietEnd: 14 }
  await read(f.call('preferences', { requestId: uuid(), preferences }))
  await f.sync(id)
  expect((await f.next()).type).toBe('changed')
  f.state.time += 2 * 3_600_000
  const quiet = f.actions.at(-1)!
  const started = Promise.withResolvers<void>()
  const slow = Promise.withResolvers<void>()
  f.state.override = async url => {
    if (url.pathname === '/graphql') { started.resolve(); await slow.promise }
    return undefined
  }
  const release = quiet.execute(quiet.signal, f.state.time)
  await started.promise
  const session = f.host.session(f.scope())
  const pause = session.change(f.control.signal, uuid(), { action: 'pause', subscriptionId: id })
  slow.resolve()
  await Promise.all([release, pause])
  expect((await f.next()).type).toBe('changed')
})

test('one notification counts a shared release revision once across overlapping small digests', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  await f.follow()
  await f.follow({ ...example, detail: release(1).tag_name })
  const preferences = { ...initialPreferences, notify: 'all' }
  await read(f.call('preferences', { requestId: uuid(), preferences }))
  const job = await read<Job>(f.call('sync', { requestId: uuid() }), 202)
  const done = await f.host.session(f.scope()).wait(job.id)
  expect(done.reports.map(report => report.inserted)).toEqual([3, 2])
  expect(await f.next()).toMatchObject({ type: 'notify', count: 3 })
})

test('ending quiet hours delivers queued alerts immediately without scheduling another refresh', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  const id = await f.follow()
  const preferences = { ...initialPreferences, notify: 'all', quietStart: 10, quietEnd: 14 }
  await read(f.call('preferences', { requestId: uuid(), preferences }))
  await f.sync(id)
  expect((await f.next()).type).toBe('changed')
  const before = f.state.requests.length
  await read(f.call('preferences', { requestId: uuid(), preferences: { ...preferences, quietStart: 0, quietEnd: 0 } }))
  const detail = await read<Detail>(f.call('detail', { subscriptionId: id }))
  expect(detail.briefs[0]!.delivery).toBe('unconfirmed')
  expect(await f.next()).toMatchObject({ type: 'notify', count: 3 })
  expect(f.actions[0]!.signal.aborted).toBeTrue()
  expect(f.state.requests).toHaveLength(before)
})

test('turning notifications off and on at the same clock tick does not replay a queued private alert', async () => {
  const f = fixture()
  await f.enable()
  await f.connect('private')
  const id = await f.follow()
  const preferences = { ...initialPreferences, notify: 'all', quietStart: 10, quietEnd: 14 }
  const configure = (notify: string) => read(f.call('preferences', { requestId: uuid(), preferences: { ...preferences, notify } }))
  await configure('all')
  await f.sync(id)
  expect((await f.next()).type).toBe('changed')
  await configure('off')
  const detail = await read<Detail>(f.call('detail', { subscriptionId: id }))
  expect(detail.briefs[0]!.delivery).toBe('silent')
  await configure('all')
  f.state.time += 2 * 3_600_000
  const quiet = f.actions.at(-1)!
  const before = f.state.requests.length
  await quiet.execute(quiet.signal, f.state.time)
  expect(f.state.requests).toHaveLength(before)
  await read(f.select(false))
  expect((await f.next()).type).toBe('revoked')
})

test('revoking during a delayed response prevents the next page, claim and watermark', async () => {
  const f = fixture()
  await f.enable()
  await f.connect()
  const id = await f.follow()
  const slow = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  f.state.override = async url => {
    if (url.pathname.endsWith('/releases')) { started.resolve(); await slow.promise }
    return undefined
  }
  const session = f.host.session(f.scope())
  const job = await read<Job>(f.call('sync', { requestId: uuid(), subscriptionId: id }), 202)
  await started.promise
  const done = session.wait(job.id).catch(() => null)
  await read(f.select(false))
  slow.resolve()
  await done
  expect(f.state.requests).toHaveLength(2)
  const other = fixture()
  await other.enable()
  const details = await read<Detail>(other.call('detail', { subscriptionId: id }))
  expect(details.subscription.lastSuccess).toBeNull()
  expect(details.briefs).toHaveLength(0)
})
