import { expect, test } from 'bun:test'
import { commit, example, identity, issue, release, repo, syncFixture } from './github.fixture.js'
import { agentEvents, publicActivityOverview, type View } from './operations.js'
import { createGitHubSource } from './source.js'
import { syncSubscription } from './sync.js'
import { counters, GitHubConnection } from './transport.js'

function link(url: URL, page: number, rel: string) {
  url.searchParams.set('page', String(page))
  return `<${url}>; rel="${rel}"`
}

test('a verified divergence retains all compare pages and still marks prior history uncertain', async () => {
  const { state, store, sync, id } = syncFixture({ ...example, kind: 'branch', detail: 'main' })
  await sync()
  const prior = store.get(id)
  state.time += 1_000
  state.head = 'd'.repeat(40)
  const rows = Array.from({ length: 103 }, (_, n) => ({ ...commit, sha: n.toString(16).padStart(40, '0') }))
  state.override = url => {
    if (!url.pathname.includes('/compare/')) return
    const first = url.searchParams.get('page') === '1'
    return Response.json({ status: 'diverged', total_commits: rows.length, commits: first ? rows.slice(0, 100) : rows.slice(100),
      ...(first ? { files: [] } : {}),
    }, { headers: first ? { link: link(url, 2, 'next') } : {} })
  }
  expect((await sync()).gaps).toContain('orphan')
  expect(store.get(id).lastSuccess).toBe(prior.lastSuccess)
  expect(store.events(id, { limit: 200, kind: 'commit' }).some(e => e.sha === rows[102]!.sha)).toBeTrue()
  state.time += 1_000
  expect((await sync()).inserted).toBe(0)
  store.close()
})

test('identical pinned file bytes replayed without validators cannot produce another observation', async () => {
  const { state, store, sync } = syncFixture({ ...example, kind: 'file', detail: 'src/api.ts' })
  state.override = url => {
    if (url.pathname.includes('/contents/')) return Response.json({
      path: 'src/api.ts', type: 'file', size: 3, content: 'YWJj', encoding: 'base64',
    })
  }
  expect((await sync()).complete).toBeTrue()
  state.time += 10_000
  expect((await sync()).inserted).toBe(0)
  store.close()
})

test('a complete listing can lose more than 100 entries; non-citable rows do not hide later search hits', async () => {
  const { id, state, store, sync, control } = syncFixture()
  const rows = Array.from({ length: 108 }, (_, i) => ({ ...release(i), name: 'needle', body: 'needle' }))
  state.override = url => {
    if (!url.pathname.endsWith('/releases')) return
    return url.searchParams.get('page') === '1' ? Response.json(rows.slice(0, 100), { headers: { link: link(url, 2, 'next') } })
      : Response.json(rows.slice(100))
  }
  await sync()
  state.override = undefined
  state.releases = []
  state.time += 1_000
  expect((await sync()).gaps).toContain('unlisted')
  expect(store.events(id, { limit: 400 }).filter(e => e.labels.includes('unlisted'))).toHaveLength(108)
  const source = createGitHubSource({ scopeId: identity.scopeId, grantId: 'grant', canRead: () => true, reader: store, selected: [store.get(id)] })
  const page = await source.search({ query: 'needle', sourceIds: [id], limit: 2 }, control.signal)
  expect(page.refs).toHaveLength(2)
  expect(page.nextCursor).toBeTruthy()
  store.close()
})

test('agent search quotes the match rather than an unrelated prefix', async () => {
  const { id, state, store, sync, control } = syncFixture()
  state.releases[0]!.body = 'long '.repeat(240) + 'target match'
  await sync()
  const view: View = {
    store, grantId: 'fixture', selected: [store.get(id)], now: state.time, signal: control.signal,
    guard: () => {}, selection: { version: 1, github: true },
  }
  const result = await agentEvents(view, { action: 'search', query: 'target match' })
  expect(result.events[0]!.quote).toContain('target match')
  expect(result.events[0]!.ref.start).toBeGreaterThan(0)
  store.close()
})

test('weekly review excludes metadata before per-source and merged limits without changing the feed or grants', async () => {
  const { id, state, store, sync, control, connection } = syncFixture()
  try {
    // The latest tags alone would fill the default review. One release is in the window and one is too old.
    state.tags = Array.from({ length: 12 }, (_, i) => ({ name: 'v0.' + i, commit: { sha: 'a'.repeat(40) } }))
    const old = new Date(state.time - 8 * 86_400_000).toISOString()
    state.releases.push({ ...release(2), published_at: old, created_at: old })
    expect((await sync()).complete).toBeTrue()
    const other = store.change('follow-other', { action: 'follow', target: { kind: 'issue', value: 'lab/other', detail: '8' } })
    state.repository = { ...repo, full_name: 'Lab/Other', node_id: 'R_other' }
    state.override = url => url.pathname.endsWith('/issues/8')
      ? Response.json({ ...issue, updated_at: new Date(state.time - 1000).toISOString() }) : undefined
    const signal = control.signal
    const guard = () => signal.throwIfAborted()
    expect((await syncSubscription({ store, connection, subscriptionId: other.id, signal, guard })).complete).toBeTrue()
    const selected: View = {
      store, signal, guard, grantId: 'fixture', selected: [store.get(id)], now: state.time,
      selection: { version: 1, github: true },
    }
    const feed = await agentEvents(selected, { action: 'events', limit: 1 })
    expect(feed.events[0]?.kind).toBe('tag')
    const review = await agentEvents(selected, { action: 'analyze' })
    expect(review.events.map(event => [event.kind, event.title, event.ref.sourceId])).toEqual([
      ['release', 'v1.1.0 · Edition 1', id],
    ])
    expect(review.incomplete).toBeFalse()

    const both = { ...selected, selected: [store.get(id), store.get(other.id)] }
    const selectedActivity = publicActivityOverview(selected)
    expect(selectedActivity.incomplete).toBeFalse()
    expect(selectedActivity.refs.map(ref => ref.sourceId)).toEqual([id, id])
    const jointActivity = publicActivityOverview(both)
    expect(jointActivity.refs.map(ref => store.event(ref.sourceId, ref.unitId)?.kind)).toEqual(['release', 'release', 'issue'])
    expect(jointActivity.refs[2]!.sourceId).toBe(other.id)
    const latest = await agentEvents(both, { action: 'analyze', limit: 1 })
    expect(latest.events.map(event => event.kind)).toEqual(['issue'])
    expect(latest.incomplete).toBeTrue()
    const pair = await agentEvents(both, { action: 'analyze', limit: 2 })
    expect(pair.events.map(event => [event.kind, event.ref.sourceId])).toEqual([['issue', other.id], ['release', id]])
    expect(pair.incomplete).toBeFalse()
    const filtered = await agentEvents(both, { action: 'analyze', query: 'Alpha 1', limit: 1 })
    expect(filtered.events).toEqual(review.events)
    expect(filtered.incomplete).toBeFalse()
  } finally {
    store.close()
  }
})

test('version review finds the exact release before limiting and verifies its body, never matching another repo by tag', async () => {
  const { id, state, store, sync, control, connection } = syncFixture({ ...example, kind: 'repository' })
  try {
    const tag = 'v1.1.0'
    const later = new Date(state.time - 1_000).toISOString()
    const near = ['v1.1.01', 'v1.1.0-rc.1', 'v1.1.0+build', 'v1.1.0.1']
    state.tags = []
    state.releases.push(...near.map((version, i) => ({
      ...release(i + 2), tag_name: version, body: 'Published ' + version, published_at: later,
    })))
    state.override = url => url.pathname.endsWith('/issues') ? Response.json([
      { ...issue, body: 'Check v1.1.0-rc.1 first, then use v1.1.0.', updated_at: later },
      { ...issue, number: 9, body: 'Only v1.1.01', updated_at: later },
    ]) : undefined
    expect((await sync()).complete).toBeTrue()
    const other = store.change('follow-tag', { action: 'follow', target: { kind: 'release', value: 'lab/other' } })
    state.repository = { ...repo, full_name: 'Lab/Other', node_id: 'R_other' }
    state.releases = []
    state.tags = [{ name: tag, commit: { sha: 'a'.repeat(40) } }]
    const signal = control.signal
    const guard = () => signal.throwIfAborted()
    expect((await syncSubscription({ store, connection, subscriptionId: other.id, signal, guard })).complete).toBeTrue()
    const view: View = {
      store, signal, guard, grantId: 'fixture', selected: [store.get(other.id), store.get(id)],
      now: state.time, selection: { version: 1, github: true },
    }
    const result = await agentEvents(view, { action: 'analyze', query: tag, limit: 2 })
    expect(result.events.map(event => [event.ref.sourceId, event.kind])).toEqual([[id, 'issue'], [id, 'release']])
    expect(result.events[0]!.quote).toBe('Check v1.1.0-rc.1 first, then use v1.1.0.')
    expect(result.incomplete).toBeFalse()
    const version = result.events[1]!
    const original = store.event(id, version.id)!
    expect(version).toMatchObject({
      title: 'v1.1.0 · Edition 1', quote: release(1).body, url: 'https://github.com/Lab/Example/releases/tag/v1.1.0',
      ref: { unitId: original.id, revision: original.revision, start: 0, end: original.text.length },
    })
    expect(version.quote).not.toContain(tag)
    for (const action of ['events', 'search']) {
      const ordinary = await agentEvents(view, { action, query: tag })
      expect(ordinary.events.some(event => event.id === version.id)).toBeFalse()
      expect(ordinary.events.some(event => event.kind === 'tag' && event.ref.sourceId === other.id)).toBeTrue()
    }
    expect((await agentEvents(view, { action: 'analyze', query: 'Edition 1' })).events).toEqual([])
    expect((await agentEvents(view, { action: 'analyze', query: 'v1.1.0-rc.1' })).events
      .filter(event => event.kind === 'release').map(event => event.title)).toEqual(['v1.1.0-rc.1 · Edition 3'])
  } finally {
    store.close()
  }
})

test('a release title with no independent body cannot create new evidence for a version', async () => {
  const { id, state, store, sync, control } = syncFixture()
  try {
    state.releases = [
      { ...release(1), body: '' },
      { ...release(2), body: '', name: 'Very long version title '.repeat(20) },
      { ...release(3), body: 'Original description', name: 'Original description' },
      { ...release(4), name: 'v1.4.0' },
      { ...release(5), body: '', name: 'Replaces v1.5.01' },
      { ...release(6), body: '', name: '' },
      { ...release(7), body: '', name: 'Release v1.7.0' },
      { ...release(8), body: '   ' },
    ]
    expect((await sync()).complete).toBeTrue()
    const view: View = {
      store, grantId: 'fixture', selected: [store.get(id)], now: state.time, signal: control.signal,
      guard: () => {}, selection: { version: 1, github: true },
    }
    for (const query of ['v1.1.0', 'v1.2.0', 'v1.3.0', 'v1.5.0', 'v1.6.0', 'v1.7.0', 'v1.8.0']) {
      expect(await agentEvents(view, { action: 'analyze', query })).toMatchObject({ events: [], incomplete: true })
    }
    const original = await agentEvents(view, { action: 'analyze', query: 'Original description' })
    expect(original.events[0]?.quote).toBe('Original description')
    const bare = await agentEvents(view, { action: 'analyze', query: 'v1.4.0' })
    expect(bare.events[0]).toMatchObject({ title: 'v1.4.0', quote: release(4).body })
    const sample = publicActivityOverview(view)
    expect(sample.incomplete).toBeTrue()
    expect(sample.refs).toEqual([bare.events[0]!.ref])
  } finally {
    store.close()
  }
})

test('the first-page poll deadline persists while a later page awaits consistency validation', async () => {
  const { state, store, sync, id } = syncFixture()
  state.override = (url, headers) => {
    if (!url.pathname.endsWith('/releases')) return
    if (url.searchParams.get('page') === '2') return Response.json([release(2)])
    const meta = { etag: '"poll"', link: link(url, 2, 'next'), 'x-poll-interval': '65' }
    return headers.has('if-none-match') ? new Response(null, { status: 304, headers: meta })
      : Response.json([release(1)], { headers: meta })
  }
  const nextAt = state.time + 65_000
  expect(await sync()).toMatchObject({ complete: false, gaps: ['poll'], nextAt })
  const count = state.requests.length
  expect(await sync()).toMatchObject({ requests: 0, complete: false, gaps: ['poll'], nextAt })
  expect(state.requests.length).toBe(count)
  expect(store.quota()).toEqual({ untilMs: 0, failures: 0 })
  expect(store.get(id).lastSuccess).toBeNull()
  state.time = nextAt
  expect(await sync()).toMatchObject({ complete: true })
  expect(store.events(id, { kind: 'release', limit: 20 })).toHaveLength(2)
  // Revalidating page 1 at the end of the sweep renewed its own interval.
  const afterSweep = state.requests.length
  expect(await sync()).toMatchObject({ complete: false, nextAt: nextAt + 65_000, gaps: ['poll'] })
  expect(state.requests.slice(afterSweep).some(r => r.path.includes('/releases'))).toBeFalse()
  store.close()
})

test('a release returning to earlier text without updated_at is one new observation, never a new publication', async () => {
  const { state, store, sync, id } = syncFixture()
  await sync()
  const first = store.latest(id, 'release:RL_1')!
  for (const body of ['B', release(1).body, 'B', release(1).body]) {
    state.time += 60_000
    state.releases[0]!.body = body
    expect(await sync()).toMatchObject({ inserted: 1, complete: true })
    const latest = store.latest(id, 'release:RL_1')!
    expect(latest.text).toBe(body)
    expect(latest.at).toBe(first.at)
    expect(latest.id).not.toBe(first.id)
    state.time += 60_000
    state.override = url => url.pathname.endsWith('/releases') ? Response.json(state.releases) : undefined
    expect(await sync()).toMatchObject({ inserted: 0, complete: true })
    state.override = undefined
  }
  expect(store.events(id, { kind: 'release', limit: 10 })).toHaveLength(5)
  expect(store.event(id, first.id)).toEqual(first)
  store.close()
})

test('a replacement public repository cannot supply later pages to an interrupted original', async () => {
  const { state, store, sync, id } = syncFixture()
  expect((await sync(1)).gaps).toEqual(['budget'])
  state.repository.node_id = 'R_REPLACEMENT'
  state.releases = [release(9)]
  expect(await sync()).toMatchObject({ complete: false, requests: 1, gaps: ['revoked'] })
  expect(state.requests.at(-1)?.path).toBe('/repos/lab/example')
  expect(store.get(id)).toMatchObject({ frozen: true, lastSuccess: null })
  expect(store.db.query("SELECT id FROM events WHERE entity LIKE 'release:%'").all()).toHaveLength(0)
  store.close()
})

test('a changed overlap after a failed page cannot complete the old sweep or silently retain missing items', async () => {
  const { state, store, sync, id } = syncFixture()
  let first = true
  state.override = url => {
    if (!url.pathname.endsWith('/releases')) return
    if (url.searchParams.get('page') === '2') return first ? new Response(null, { status: 503 }) : Response.json([release(3)])
    return Response.json([release(first ? 1 : 2)], { headers: { link: link(url, 2, 'next') } })
  }
  expect((await sync()).gaps).toContain('network')
  first = false
  expect(await sync()).toMatchObject({ complete: false, gaps: ['drift'] })
  expect(store.get(id).lastSuccess).toBeNull()
  expect((await sync()).complete).toBeTrue()
  expect(store.events(id, { kind: 'release', limit: 20 }).filter(e => !e.labels.includes('unlisted'))).toHaveLength(3)
  store.close()
})

test('reconnecting from a different project cannot bypass a shared account or anonymous retry deadline', async () => {
  const { state, store, connection, runtime, control } = syncFixture()
  const signal = control.signal
  state.override = () => new Response(null, { status: 429, headers: { 'retry-after': '60' } })
  await expect(connection.reader(signal, counters(), 1).get('/repos/lab/example')).rejects.toThrow()
  const other = new GitHubConnection('github.com', runtime)
  await expect(other.reader(signal, counters(), 1).get('/repos/lab/other')).rejects.toThrow()
  expect(state.requests).toHaveLength(1)
  state.private = true
  state.override = undefined
  await other.bindPrivate(signal)
  expect(state.requests).toHaveLength(2)
  state.override = () => new Response(null, { status: 429, headers: { 'retry-after': '60' } })
  await expect(other.reader(signal, counters(), 1).verify('Lab/Other')).rejects.toThrow()
  const reload = new GitHubConnection('github.com', runtime)
  await expect(reload.bindPrivate(signal)).rejects.toThrow()
  expect(state.requests).toHaveLength(3)
  state.time += 60_000
  state.override = undefined
  const retry = new GitHubConnection('github.com', runtime)
  await retry.bindPrivate(signal)
  expect(state.requests).toHaveLength(4)
  store.close()
})

test('a service outage with Retry-After pauses that source without consuming the shared GitHub quota', async () => {
  const { state, store, sync, connection, control } = syncFixture()
  try {
    state.override = () => new Response(null, { status: 503, headers: { 'retry-after': '90' } })
    const nextAt = state.time + 90_000
    expect(await sync()).toMatchObject({ requests: 1, gaps: ['network'], nextAt })
    expect(await sync()).toMatchObject({ requests: 0, gaps: ['network'], nextAt })
    expect(store.quota()).toEqual({ untilMs: 0, failures: 0 })
    state.override = () => Response.json(repo)
    await connection.reader(control.signal, counters(), 1).get('/repos/lab/other')
    state.override = undefined
    state.time = nextAt
    expect(await sync()).toMatchObject({ complete: true, nextAt: 0 })
    expect(state.credentials).toBe(0)
  } finally { store.close() }
})

test('missing sources and denied credentials do not turn an unrelated retry header into an account limit', async () => {
  for (const [status, gap, retry] of [[404, 'missing', '90'], [401, 'revoked', '90'], [403, 'revoked', 'invalid']] as const) {
    const { state, store, sync, connection, id } = syncFixture()
    try {
      state.override = () => Response.json({ message: 'Access denied' }, { status, headers: { 'retry-after': retry } })
      expect(await sync()).toMatchObject({ gaps: [gap], nextAt: 0 })
      expect(store.get(id).frozen).toBeTrue()
      expect(connection.retryAt).toBe(0)
      expect(store.quota()).toEqual({ untilMs: 0, failures: 0 })
    } finally { store.close() }
  }
})

test('the last permitted response is usable and the following read carries the actual reset time', async () => {
  const { state, store, connection, control } = syncFixture()
  try {
    const retryAt = state.time + 90_000
    const headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(retryAt / 1000) }
    state.override = () => Response.json(repo, { headers })
    const reader = connection.reader(control.signal, counters(), 3, store)
    expect((await reader.get('/repos/lab/example')).data).toEqual(repo)
    await expect(reader.get('/repos/lab/other')).rejects.toMatchObject({ gap: 'rate', retryAt })
    expect(state.requests).toHaveLength(1)
    state.time = retryAt
    state.override = undefined
    expect(connection.retryAt).toBe(0)
    await reader.get('/repos/lab/example')
    expect(state.requests).toHaveLength(2)
  } finally { store.close() }
})

test('a 403 reporting secondary rate limiting without headers backs off without freezing the repository', async () => {
  const { state, store, sync, id } = syncFixture()
  state.override = () => Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 })
  expect(await sync()).toMatchObject({ nextAt: state.time + 60_000, gaps: ['rate'] })
  expect(store.get(id).frozen).toBeFalse()
  expect((await sync()).requests).toBe(0)
  state.time += 60_000
  expect(await sync()).toMatchObject({ nextAt: state.time + 120_000, gaps: ['rate'] })
  state.time += 120_000
  state.override = undefined
  expect((await sync()).complete).toBeTrue()
  store.close()
})

test('successful overlap probes cannot reset repeated secondary limits on page two', async () => {
  const { state, store, sync } = syncFixture()
  state.override = url => {
    if (!url.pathname.endsWith('/releases')) return
    if (url.searchParams.get('page') === '2') return new Response(null, { status: 429 })
    return Response.json([release(1)], { headers: { link: link(url, 2, 'next') } })
  }
  expect(await sync()).toMatchObject({ nextAt: state.time + 60_000, gaps: ['rate'] })
  state.time += 60_000
  expect(await sync()).toMatchObject({ nextAt: state.time + 120_000, gaps: ['rate'] })
  state.time += 120_000
  state.override = undefined
  expect((await sync()).gaps).toContain('drift')
  expect((await sync()).complete).toBeTrue()
  expect(store.quota()).toEqual({ failures: 0, untilMs: 0 })
  state.override = () => new Response(null, { status: 403 })
  expect(await sync()).toMatchObject({ nextAt: 0, gaps: ['revoked'] })
  store.close()
})

test('a short nonterminal search or comparison page cannot stand in for 100 items', async () => {
  const topic = syncFixture({ kind: 'topic', value: 'retrieval' })
  topic.state.override = url => Response.json({ items: [repo], total_count: 101, incomplete_results: false },
    { headers: { link: link(url, 2, 'next') } })
  expect((await topic.sync()).gaps).toContain('partial')
  expect(topic.store.get(topic.id).lastSuccess).toBeNull()
  topic.store.close()

  const { state, store, id, sync } = syncFixture({ ...example, kind: 'branch', detail: 'main' })
  await sync()
  const base = store.get(id).head
  state.head = 'b'.repeat(40)
  state.override = url => url.pathname.includes('/compare/')
    ? Response.json({ status: 'ahead', total_commits: 101, commits: [commit], files: [] },
      { headers: { link: link(url, 2, 'next') } })
    : undefined
  expect((await sync()).gaps).toContain('partial')
  expect(store.get(id).head).toEqual(base)
  store.close()
})

test('next is a valid repo name and a 304 can advertise a new page', async () => {
  const { state, runtime, control, store } = syncFixture()
  const reader = new GitHubConnection('github.com', runtime).reader(control.signal, counters(), 3)
  const path = '/repos/lab/next/releases?page=2'
  state.override = url => Response.json([], { headers: { etag: '"v1"', link: link(url, 1, 'prev') } })
  const page = await reader.get(path)
  expect(page.validator.next).toBeFalse()
  state.override = url => new Response(null, { status: 304, headers: { link: link(url, 3, 'next') } })
  const next = await reader.get(path, page.validator)
  expect(next.validator.next).toBeTrue()
  store.close()
})
