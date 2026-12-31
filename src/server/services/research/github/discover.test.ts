import { expect, test } from 'bun:test'
import { discoverRepositories } from './discover.js'
import { fixtureRuntime } from './github.fixture.js'
import { counters, GitHubConnection } from './transport.js'

function project(name = 'observations') {
  return {
    full_name: 'Lab/' + name, name, owner: { login: 'Lab' }, private: false, visibility: 'public',
    html_url: 'https://github.com/Lab/' + name, description: 'Read station observations',
    stargazers_count: 12, language: 'Python', updated_at: '2026-03-05T10:11:12Z', license: { spdx_id: 'MIT' },
  }
}

function search(items: unknown[], incomplete = false, headers?: HeadersInit) {
  return Response.json({ total_count: items.length, incomplete_results: incomplete, items }, { headers })
}

function setup() {
  const { runtime, state } = fixtureRuntime()
  const controller = new AbortController()
  const run = (term = 'station observations') => discoverRepositories(term, controller.signal, runtime)
  return { runtime, state, controller, run }
}

test('public discovery rejects paths, operators, identifiers and credentials before any network I/O', async () => {
  const { run, state } = setup()
  for (const term of ['', 'x', 'a'.repeat(129), 'D:\\lab\\inputs', '../lab', 'Lab/Example', 'lab.net', 'www.lab.cn',
    'https://lab.org', 'data@example.test', 'user:example', 'a OR b', 'station\nfiles', 'Bearer abcdefgh',
    'ghp_example123', 'github_pat_example', 'sk-example12345678901234567890', 'tag=secret', 'a'.repeat(40)]) {
    expect(await run(term)).toEqual({ status: 'invalid', items: [] })
  }
  expect(state.requests).toHaveLength(0)
  expect(state.credentials).toBe(0)
})

test('one anonymous public query returns at most five distinct repositories without reading their contents', async () => {
  const { run, state } = setup()
  state.override = (url, headers, init) => {
    expect(url.origin + url.pathname).toBe('https://api.github.com/search/repositories')
    expect(url.searchParams.get('q')).toBe('气象 ERA5 v2.0 is:public')
    expect(init.credentials).toBe('omit')
    expect(headers.has('authorization')).toBeFalse()
    return search([project(), project('Observations'), ...Array.from({ length: 7 }, (_, i) => project('data' + i))])
  }
  const result = await run('气象 ERA5 v2.0')
  expect(result.status).toBe('ok')
  expect(result.items).toHaveLength(5)
  expect(result.items[0]).toEqual({
    name: 'Lab/observations', url: 'https://github.com/Lab/observations', description: 'Read station observations',
    language: 'Python', stars: 12, updated: '2026-03-05T10:11:12Z', license: 'MIT',
  })
  expect(result.items[1]?.name).toBe('Lab/data0')
  expect(state.requests).toHaveLength(1)
  expect(state.credentials).toBe(0)
})

test('rejects private, ambiguous or spoofed identities and drops unsafe optional fields', async () => {
  const { run, state } = setup()
  state.override = () => search([
    { ...project('hidden'), private: true }, { ...project('other'), visibility: 'internal' },
    { ...project('unknown'), private: undefined }, { ...project('link'), html_url: 'https://github.com@evil.invalid/Lab/link' },
    { ...project('mismatch'), name: 'another' }, { ...project('elsewhere'), owner: { login: 'Another' } },
    project('..'), { ...project('clean'), description: 'Bearer leakme123', language: '<script>', stargazers_count: -5,
      license: { spdx_id: 'NOASSERTION' }, updated_at: 'yesterday' },
  ])
  expect(await run()).toEqual({ status: 'ok', items: [{ name: 'Lab/clean', url: 'https://github.com/Lab/clean' }] })
})

test('an empty result requires a valid, complete response, even when the API returns HTTP 200', async () => {
  for (const [reply, status] of [
    [search([]), 'empty'], [search([], true), 'unavailable'], [search([{ ...project(), private: true }]), 'unavailable'],
    [Response.json({ items: [] }), 'unavailable'], [new Response(null, { status: 403 }), 'unavailable'],
    [new Response(' '.repeat(4 * 1024 * 1024) + '{"total_count":0,"incomplete_results":false,"items":[]}'), 'unavailable'],
    [new Response(null, { status: 302, headers: { location: 'https://elsewhere.invalid/' } }), 'unavailable'],
    [new Response(null, { status: 503 }), 'network'],
  ] as const) {
    const { state, run } = setup()
    state.override = () => reply
    expect(await run()).toMatchObject({ status, items: [] })
    expect(state.requests).toHaveLength(1)
  }
})

test('serializes discovery, honors the server poll interval and never automatically repeats a query', async () => {
  const { state, run } = setup()
  let finish!: (response: Response) => void
  const reply = new Promise<Response>(resolve => { finish = resolve })
  state.override = () => reply
  const first = run()
  const concurrent = await run('forecast')
  expect(concurrent).toMatchObject({ status: 'poll', items: [] })
  expect(concurrent.retryAt).toBeGreaterThanOrEqual(state.time + 6000)
  finish(search([project()], false, { 'x-poll-interval': '90' }))
  expect((await first).status).toBe('ok')
  expect(await run('forecast')).toEqual({ status: 'poll', items: [], retryAt: state.time + 90_000 })
  state.time += 90_000
  expect(state.requests).toHaveLength(1)
  state.override = () => search([])
  expect((await run('forecast')).status).toBe('empty')
  expect((await run('temperature')).status).toBe('poll')
  expect(state.requests).toHaveLength(2)
})

test('respects shared anonymous quota, backs off on secondary limits and keeps transport errors separate', async () => {
  const { runtime, state, controller, run } = setup()
  const reader = new GitHubConnection('github.com', runtime).reader(controller.signal, counters(), 2)
  state.override = () => new Response(null, { status: 429, headers: { 'retry-after': '75' } })
  await expect(reader.get('/repos/lab/observations')).rejects.toThrow()
  expect(await run()).toEqual({ status: 'rate', retryAt: state.time + 75_000, items: [] })
  expect(state.requests).toHaveLength(1)
  state.time += 75_000
  state.override = () => Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 })
  expect(await run()).toEqual({ status: 'rate', retryAt: state.time + 60_000, items: [] })
  state.time += 60_000
  expect(await run()).toEqual({ status: 'rate', retryAt: state.time + 120_000, items: [] })
  state.time += 120_000
  state.override = () => { throw new Error('never expose this') }
  expect(await run()).toMatchObject({ status: 'network', items: [] })
  expect(state.requests).toHaveLength(4)
  expect(state.credentials).toBe(0)
})

test('a cancelled operation does not begin an anonymous search', async () => {
  const { state, run, controller } = setup()
  controller.abort()
  await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
  expect(state.requests).toHaveLength(0)
})

test('a valid minimal response clears secondary backoff and optional fields remain absent', async () => {
  const { state, run } = setup()
  const limited = () => new Response(null, { status: 429 })
  state.override = limited
  await run()
  state.time += 60_000
  state.override = () => search([{ private: false, full_name: 'Lab/data', html_url: 'https://github.com/Lab/data' }])
  expect(await run()).toEqual({ status: 'ok', items: [{ name: 'Lab/data', url: 'https://github.com/Lab/data' }] })
  state.time += 6_000
  state.override = limited
  expect(await run()).toEqual({ status: 'rate', items: [], retryAt: state.time + 60_000 })
})
