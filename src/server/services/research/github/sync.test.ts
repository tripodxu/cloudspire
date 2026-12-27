import { describe, expect, mock, test } from 'bun:test'
import { GitHubConnection, counters } from './transport.js'
import { example, fixtureRuntime, head, issue, release, repo, syncFixture, when } from './github.fixture.js'
import type { Target } from './types.js'

describe('GitHub official read-only collection', () => {
  test.each([
    ['repository', 'example', undefined, 'commit'],
    ['project', 'example', '10.00/demo', 'file'],
    ['release', 'example', 'v1.1.0', 'release'],
    ['dependency', 'example', 'tokenizer@^1.0.0', 'release'],
    ['file', 'example', 'src/api.ts', 'file'],
    ['directory', 'example', 'src', 'file'],
    ['branch', 'example', 'feature/new', 'commit'],
    ['issue', 'example', '8', 'issue'],
    ['pr', 'example', '8', 'pr'],
    ['developer', 'user', undefined, 'repository'],
    ['organization', 'lab', undefined, 'repository'],
    ['topic', 'research', undefined, 'repository'],
    ['keyword', 'learn machines', undefined, 'repository'],
  ] as const)('%s commits facts with no private credentials or remote writes', async (kind, value, detail, expected) => {
    const { store, state, sync, id } = syncFixture({ kind, value: value === 'example' ? 'lab/example' : value, detail } as Target)
    const report = await sync()
    expect(report).toMatchObject({ complete: true, gaps: [] })
    const events = store.events(id, { limit: 20 })
    const found = events.find(event => event.kind === expected)
    expect(found?.url).toStartWith('https://github.com/Lab/Example')
    expect(store.get(id).lastSuccess).toBe(state.time)
    expect(state.credentials).toBe(0)
    expect(state.requests.every(r => !r.auth && r.method === 'GET')).toBeTrue()
    if (kind === 'dependency') expect(found?.labels).toContain('matches')
    if (kind === 'project') expect(found?.text).toContain('10.00/demo')
    if (kind === 'repository') {
      expect(events.find(e => e.kind === 'pr')?.labels).toContain('merged')
      expect(found?.labels).toContain('breaking')
    }
    state.time += 1_000
    expect((await sync()).inserted).toBe(0)
    expect((await sync()).bytes).toBe(0)
    store.close()
  })

  test('first page 304 skips body parsing but still checks later pages and old release body edits', async () => {
    const { state, sync, store, id } = syncFixture()
    const read = mock(() => { throw new Error('Unexpected read of a 304 response') })
    const unchanged = mock(() => {
      const response = new Response(null, { status: 304 })
      // A real 304 has no payload. Distinguish releasing the stream from trying
      // to consume it, even if the caller catches and ignores a parsing failure.
      Object.defineProperty(response, 'body', {
        value: { async cancel() {}, getReader: read, [Symbol.asyncIterator]: read },
      })
      for (const key of ['json', 'text', 'arrayBuffer', 'bytes', 'blob', 'formData']) {
        Object.defineProperty(response, key, { value: read })
      }
      return response
    })
    let edit = 'prior'
    state.override = (url, headers) => {
      if (!url.pathname.endsWith('releases')) return
      if (url.searchParams.get('page') === '2') return Response.json([{ ...release(2), body: edit }, release(1)])
      if (headers.has('if-none-match')) return unchanged()
      url.searchParams.set('page', '2')
      return Response.json([release(1)], { headers: { etag: '"a"', link: `<${url}>; rel="next"` } })
    }
    expect(await sync()).toMatchObject({ inserted: 4, complete: true })
    edit = 'updated'
    state.time += 1000
    expect(await sync()).toMatchObject({ inserted: 1, complete: true, unchanged: 4 })
    expect(unchanged).toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(store.events(id, { limit: 20 }).map(item => item.text)).toContain('prior')
    expect(store.events(id, { limit: 20 }).map(item => item.text)).toContain('updated')
    store.close()
  })

  test.each([403, 429])('rate %s honors the stricter reset and retry with no forbidden calls', async status => {
    const { state, sync, store, id } = syncFixture()
    const reset = state.time + 35_000
    state.override = () => new Response(null, { status, headers: {
      'retry-after': '12', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset / 1000),
    } })
    expect(await sync()).toMatchObject({ complete: false, nextAt: reset, gaps: ['rate'] })
    state.time += 34_999
    expect((await sync()).requests).toBe(0)
    expect(store.get(id).lastSuccess).toBeNull()
    state.override = undefined
    state.time++
    expect((await sync()).complete).toBeTrue()
    store.close()
  })

  test('stable identity survives a redirect but refuses name reuse, 404 and remote redirect', async () => {
    const { state, sync, store, id } = syncFixture()
    await sync()
    const success = state.time
    state.time += 60_000
    state.override = url => url.pathname === '/repos/lab/example'
      ? new Response(null, { status: 301, headers: { location: '/repos/Lab/NewName' } }) : undefined
    state.repository.full_name = 'Lab/NewName'
    expect((await sync()).complete).toBeTrue()
    expect(store.get(id).repo).toBe('Lab/NewName')
    expect(store.events(id, { limit: 10 }).some(e => e.labels.includes('renamed'))).toBeTrue()
    state.override = () => new Response(null, { status: 404 })
    expect((await sync()).gaps).toEqual(['missing'])
    expect(() => store.events(id, { limit: 5 })).toThrow()
    state.override = () => new Response(null, { status: 302, headers: { location: 'https://other.invalid/fake' } })
    expect(await sync()).toMatchObject({ requests: 1, gaps: ['revoked'] })
    state.override = undefined
    state.repository.node_id = 'R_REPLACEMENT'
    expect((await sync()).gaps).toEqual(['revoked'])
    expect(store.get(id).lastSuccess).toBe(success + 60_000)
    store.close()
  })

  test('tag moves, same tag reissued and loss of listing are separate from proof of deletion', async () => {
    const { state, store, sync, id } = syncFixture()
    await sync()
    state.time += 1000
    state.releases = [{ ...release(3), tag_name: release(1).tag_name }]
    state.tags[0]!.commit.sha = 'b'.repeat(40)
    expect(await sync()).toMatchObject({ inserted: 3, gaps: ['unlisted'] })
    const moved = store.events(id, { limit: 10 }).find(e => e.labels.includes('moved'))
    expect(moved?.base).toBe(head)
    expect(moved?.url).toEndWith('b'.repeat(40))
    expect((await sync()).inserted).toBe(0)
    store.close()
  })

  test('change during pagination is incomplete even after every page returns 200', async () => {
    const { state, store, sync, id } = syncFixture()
    let first = 0
    state.override = url => {
      if (!url.pathname.endsWith('releases')) return
      if (url.searchParams.get('page') === '2') return Response.json([release(2)])
      url.searchParams.set('page', '2')
      return Response.json([release(++first)], { headers: { link: `<${url}>; rel="next"` } })
    }
    expect((await sync()).gaps).toEqual(['drift'])
    expect(store.get(id).lastSuccess).toBeNull()
    store.close()
  })

  test('diverged comparison, truncation and missing base never assert complete coverage', async () => {
    const { state, store, sync, id } = syncFixture({ ...example, kind: 'branch', detail: 'main' })
    const before = state.time
    await sync()
    state.time += 5_000
    state.head = 'b'.repeat(40)
    state.override = url => url.pathname.includes('/compare/') ? Response.json({
      status: 'diverged', commits: [], total_commits: 0,
      files: [{ filename: 'old.ts', status: 'removed', additions: 0, deletions: 40 }],
    }) : undefined
    expect(await sync()).toMatchObject({ complete: false, gaps: ['orphan', 'truncated'] })
    expect(store.get(id).lastSuccess).toBe(before)
    state.override = url => url.pathname.includes('/compare/') ? new Response(null, { status: 404 }) : undefined
    expect(await sync()).toMatchObject({ complete: false, gaps: ['orphan'] })
    expect(store.events(id, { limit: 10 }).some(e => e.labels.includes('diverged'))).toBeTrue()
    store.close()
  })

  test('missing page, partial search, invalid data and no validator never advance coverage', async () => {
    const { state, store, sync, id } = syncFixture({ kind: 'keyword', value: 'testing' })
    for (const output of [
      { items: [repo], total_count: 2, incomplete_results: false },
      { items: [], total_count: 0, incomplete_results: true },
      { items: [issue], total_count: 1, incomplete_results: false },
    ]) {
      state.override = () => Response.json(output)
      expect((await sync()).complete).toBeFalse()
    }
    state.override = () => new Response(null, { status: 304 })
    expect((await sync()).gaps).toEqual(['partial'])
    state.override = () => Response.json({ items: [repo], total_count: 1024, incomplete_results: false }, { headers: { etag: 'search' } })
    expect((await sync()).gaps).toEqual(['truncated'])
    state.override = () => new Response(null, { status: 304 })
    expect((await sync()).complete).toBeFalse()
    expect(store.get(id).lastSuccess).toBeNull()
    store.close()
  })

  test('cancellation and pause during transport discard the late page', async () => {
    for (const cancel of [false, true]) {
      const { state, store, sync, id, control } = syncFixture()
      state.override = url => {
        if (!url.pathname.endsWith('releases')) return
        if (cancel) control.abort()
        else store.change('pause', { action: 'pause', subscriptionId: id })
        return Response.json([release(1)])
      }
      if (cancel) await expect(sync()).rejects.toThrow()
      else expect((await sync()).complete).toBeFalse()
      expect(store.get(id).lastSuccess).toBeNull()
      expect(store.db.query("SELECT id FROM events WHERE entity LIKE 'release:%'").all()).toHaveLength(0)
      store.close()
    }
  })

  test('only an explicit credential binds private data and GraphQL partial errors stop access', async () => {
    const { state, runtime } = fixtureRuntime()
    state.private = true
    const connection = new GitHubConnection('github.com', runtime)
    const signal = new AbortController().signal
    await connection.bindPrivate(signal)
    const reader = connection.reader(signal, counters(), 8)
    expect((await reader.verify('Lab/Example')).id).toBe(repo.node_id)
    state.override = () => Response.json({ errors: [{ type: 'INTERNAL' }], data: { repository: repo } })
    await expect(reader.verify('Lab/Example')).rejects.toThrow('partial')
    state.override = undefined
    state.viewer = 'U2'
    await expect(reader.verify('Lab/Example')).rejects.toThrow('revoked')
    state.token = 'switched'
    await expect(reader.get('/user')).rejects.toThrow('revoked')
    expect(state.requests).toHaveLength(4)
    expect(state.requests.every(r => r.auth && !r.path.includes(state.token))).toBeTrue()
  })

  test('no bearer, signed link or untrusted continuation in snapshots', async () => {
    const { state, store, id, sync } = syncFixture()
    state.releases = [{ ...release(9), body: 'Bearer abcDEF123456' }, { ...release(8), body: 'https://example.invalid/?sig=secret' }]
    expect((await sync()).gaps).toContain('redacted')
    const events = JSON.stringify(store.events(id, { limit: 10 }))
    expect(events).not.toContain('abcDEF')
    expect(events).not.toContain('secret')
    state.override = url => url.pathname.endsWith('releases') ? Response.json([release(2)], { headers: {
      link: '<https://example.invalid/data?page=2>; rel="next"', 'last-modified': when,
    } }) : undefined
    expect((await sync()).gaps).toEqual(['partial'])
    store.close()
  })
})
