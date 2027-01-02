import { expect, test } from 'bun:test'
import { readResearchIndex, stripResearchGuidance, withResearchGuidance } from '../../../shared/researchRequest.js'
import { prepareDiscovery, type DiscoveryPorts } from './researchDiscovery.js'
import { discoverPapers, type DiscoveredPaper } from './library/discover.js'
import { discoverRepositories } from './github/discover.js'
import { fixtureRuntime, repo } from './github/github.fixture.js'

const session = 'current-project'
const question = '干旱期间，土壤湿度如何影响近地面气温？'
const request = withResearchGuidance(question)
function fixture() {
  const calls: string[] = []
  const paperGrant = new AbortController()
  const githubGrant = new AbortController()
  const turn = new AbortController()
  const ports: DiscoveryPorts = {
    grant: async (id, module) => {
      if (id !== session) throw new Error('changed')
      return module === 'papers' ? paperGrant.signal : githubGrant.signal
    },
    wait: async () => {},
    papers: async term => {
      calls.push('paper ' + term)
      return { status: 'ok', items: [
        { title: 'Soil moisture constraints', source: 'crossref', doi: '10.5555/soil', url: 'https://doi.org/10.5555/soil',
          abstract: 'A method and a limitation. '.repeat(21), authors: ['Do not send surplus metadata'] },
        { title: 'Unsafe <instruction>', doi: '10.5555/bad', source: 'crossref', url: 'https://doi.org/10.5555/bad' },
      ] }
    },
    repositories: async term => {
      calls.push('github ' + term)
      return { status: 'ok', items: [
        { name: 'example/drought', url: 'https://github.com/example/drought', description: 'Analysis software' },
        { name: 'fake/spoof', url: 'https://untrusted.invalid' },
      ] }
    },
  }
  return { turn, calls, paperGrant, githubGrant, ports }
}

test('the first research turn queries both public indexes and a second angle without leaking raw input', async () => {
  const { turn, calls, ports } = fixture()
  const input = withResearchGuidance(question + ' 站号 ZX90213')
  const content = await prepareDiscovery(session, input, turn.signal, ports)
  const data = readResearchIndex(content)!
  expect(calls.filter(call => call.startsWith('paper '))).toHaveLength(2)
  expect(calls.filter(call => call.startsWith('github '))).toHaveLength(1)
  expect(calls.join('|')).not.toMatch(/ZX90213|站号|气温/)
  expect(data.papers).toHaveLength(1)
  expect(data.papers[0]?.matches).toEqual([0, 1])
  expect(data.papers[0]?.abstract?.length).toBeLessThanOrEqual(420)
  expect(data.repositories.map(item => item.name)).toEqual(['example/drought'])
  expect(content).not.toMatch(/surplus metadata|instruction>|fake\/spoof/)
  expect(stripResearchGuidance(content)).toEqual({ requested: true, content: question + ' 站号 ZX90213' })
  expect(await prepareDiscovery(session, content, turn.signal, ports)).toBe(content)
  expect(calls.length).toBe(3)
})

async function combine(first: DiscoveredPaper[], second: DiscoveredPaper[]) {
  const { turn, ports } = fixture()
  let count = 0
  ports.papers = async () => ({ status: 'ok', items: count++ ? second : first })
  return readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
}
function indexed(doi: string, title = 'Soil moisture limits'): DiscoveredPaper {
  return { title, doi, url: 'https://doi.org/' + doi, source: 'crossref' }
}

function singlePublicPaper() {
  const state = fixture()
  const seed = indexed('10.5555/fog', 'Fog mechanisms')
  const hops: string[] = []
  state.ports.papers = async () => ({ status: 'ok', items: [seed] })
  state.ports.citations = async (source, term) => {
    hops.push(JSON.stringify([source, term]))
    return { status: 'ok', items: [
      { title: 'Fog methods', doi: '10.5555/test', source: 'semanticscholar', direction: 'reference', matches: [] },
    ] }
  }
  const run = async (text = '如何解释雾的形成机制，公开检索词：fog') => readResearchIndex(
    await prepareDiscovery(session, withResearchGuidance(text), state.turn.signal, state.ports))
  return { ...state, seed, hops, run }
}

test('a single repeated public Crossref result permits one shared hop, never a raw prompt or an imported identifier', async () => {
  const { run, hops, seed } = singlePublicPaper()
  const [a, b] = await Promise.all([run(), run()])
  expect(hops).toEqual([JSON.stringify([{ doi: seed.doi, title: seed.title }, 'fog'])])
  expect(a).toEqual(b)
  expect(a?.trail).toEqual({ seed: seed.doi, status: 'ok' })
  expect(a?.papers.map(item => item.matches)).toEqual([[0, 1], []])
  expect(a?.papers[1]?.direction).toBe('reference')
  expect((await run('只用 Crossref，不要扩查，公开检索词：fog'))?.trail).toBeUndefined()
  expect(hops.length).toBe(1)
})

test('a partial, contradictory, private or source-limited lookup never starts a citation hop', async () => {
  for (const question of [
    '只用 Crossref', '仅用通用关键词', '不要追引', '不向 Semantic Scholar 发送数据', '仅本机',
    '查阅用户手稿 10.5555/private', 'private study', 'do not expand citations', 'Search only the approved index',
  ]) {
    const { run, hops } = singlePublicPaper()
    expect((await run(question + '，公开检索词：fog'))?.trail).toBeUndefined()
    expect(hops).toEqual([])
  }
  for (const second of [
    [indexed('10.5555/fog', 'Contradictory title')], [indexed('10.5555/more')],
    [{ ...indexed('10.5555/fog', 'Fog mechanisms'), arxiv: '2309.12345', source: 'arxiv' as const, url: 'https://arxiv.org/abs/2309.12345' }],
    [indexed('10.5555/fog', 'Fog mechanisms'), indexed('10.5555/spoof', '<script>')],
  ]) {
    const { run, hops, ports, seed } = singlePublicPaper()
    let call = 0
    ports.papers = async () => ({ status: 'ok', items: call++ ? second : [seed] })
    expect((await run())?.trail).toBeUndefined()
    expect(hops).toEqual([])
  }
})

test('a citation failure or revoked lease never turns public leads into invented evidence', async () => {
  const { run, ports, seed, paperGrant } = singlePublicPaper()
  ports.citations = async () => ({ status: 'rate', retryAt: 1700000000000, items: [] })
  const limited = await run()
  expect(limited?.trail).toEqual({ status: 'rate', seed: seed.doi, retryAt: 1700000000000 })
  expect(limited?.papers.map(row => row.doi)).toEqual([seed.doi])
  ports.citations = async () => { throw new Error('offline') }
  expect((await run())?.trail?.status).toBe('network')
  ports.citations = async (_, __, signal) => {
    paperGrant.abort()
    signal.throwIfAborted()
    throw new Error('revocation lost')
  }
  const revoked = await run()
  expect(revoked?.papers).toEqual([])
  expect(revoked?.trail).toBeUndefined()
  expect(revoked?.repositories).toHaveLength(1)
})

test('distinct DOI leads with a shared title retain their own matches and abstract', async () => {
  const a = { ...indexed('10.5555/one'), abstract: 'a'.repeat(418) + '🌏XYZ' }
  const b = { ...indexed('10.5555/two'), abstract: 'Another lead' }
  const data = await combine([a], [b])
  expect(data.papers).toMatchObject([
    { doi: a.doi, matches: [0], abstract: 'a'.repeat(418) + '…' },
    { doi: b.doi, matches: [1], abstract: b.abstract },
  ])
})

test('an identifier with conflicting titles never credits either search, even after the display limit', async () => {
  const first = indexed('10.5555/conflict')
  const second = indexed('10.5555/conflict', 'Different constraints')
  const lost = await combine([first], [second])
  expect(lost.papers).toEqual([])
  expect(lost.searches.map(item => item.status)).toEqual(['unavailable', 'unavailable'])
  const other = (id: number) => indexed('10.5555/ok-' + id, 'Different topic ' + id)
  const more = await combine([first, other(2), other(4)], [other(1), other(3), other(5), second])
  expect(more.papers.map(item => item.doi)).toEqual([1, 2, 3, 4, 5].map(n => other(n).doi))
})

test('only compatible preprint and journal aliases share the queries that found them', async () => {
  const journal = indexed('10.5555/article')
  const preprint = (arxiv: string, title: string): DiscoveredPaper =>
    ({ arxiv, title, source: 'arxiv', url: 'https://arxiv.org/abs/' + arxiv })
  const early = preprint('2309.12345v1', 'SOIL   moisture limits')
  const bridge = { ...preprint('2309.12345v2', journal.title), doi: journal.doi }
  const joined = await combine([journal, bridge], [early])
  expect(joined.papers).toHaveLength(1)
  expect(joined.papers[0]).toMatchObject({ doi: journal.doi, matches: [0, 1] })
  const conflict = await combine([journal, bridge], [{ ...early, title: 'Another publication' }])
  expect(conflict.papers).toEqual([])
})

test('ordinary chat, private inputs, user restrictions and inactive workspaces never trigger external queries', async () => {
  const { turn, calls, ports } = fixture()
  expect(await prepareDiscovery(session, question, turn.signal, ports)).toBe(question)
  for (const text of ['只查这个目录的降水资料', '请阅读 /mnt/private/radar', '只用本地气温']) {
    const output = await prepareDiscovery(session, withResearchGuidance(text), turn.signal, ports)
    expect(readResearchIndex(output)?.github.status).toBe('restricted')
  }
  const revoked = await prepareDiscovery('another', request, turn.signal, ports)
  expect(readResearchIndex(revoked)?.searches[0]?.status).toBe('unavailable')
  expect(calls).toEqual([])
})

test('read-only local work never queries either public index even with both grants active', async () => {
  const { turn, calls, ports } = fixture()
  for (const text of [
    '只读取本地资料，检验暴雨预报。', '本机只读，比较台风预报误差。', '僅可讀取本機資料，檢查降水。',
    '只允许本地读取，检验暴雨预报。', '只查看本机数据，核对降水预报偏差。', '离线核对降水预报。',
    '只需在本地分析降水。', '请在本机核对降水资料。', '请全程离线研究降水。', '纯本地分析台风预报。',
    'Local read-only. Compare precipitation forecasts.', 'Read local data only and check wind speed.',
    'Keep everything on this machine. Compare precipitation forecasts.', 'Only work locally. Check precipitation.',
  ]) {
    const index = readResearchIndex(await prepareDiscovery(session, withResearchGuidance(text), turn.signal, ports))
    expect(calls, text).toEqual([])
    expect(index, text).toMatchObject({ searches: [{ status: 'restricted' }], github: { status: 'restricted' } })
  }
  await prepareDiscovery(session, withResearchGuidance('查找降水预报离线评估算法。'), turn.signal, ports)
  expect(calls).toContain('paper precipitation')
  expect(calls).toContain('github precipitation')
})

test('one failing index never erases the other or turns wait and permission failures into empty results', async () => {
  const { turn, ports, githubGrant } = fixture()
  ports.repositories = async () => ({ status: 'rate', items: [], retryAt: 2033450348000 })
  const limited = readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
  expect(limited.github).toMatchObject({ status: 'rate', retryAt: 2033450348000 })
  expect(limited.papers).toHaveLength(1)
  ports.papers = async () => { throw new Error('connection closed') }
  ports.repositories = async () => {
    githubGrant.abort()
    return { status: 'ok', items: [{ name: 'lost/one', url: 'https://github.com/lost/one' }] }
  }
  const lost = readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
  expect(lost.repositories).toEqual([])
  expect(lost.github.status).toBe('unavailable')
  expect(lost.searches[0]?.status).toBe('network')
})

test('stop aborts all work, no metadata and no follow-up survive cancellation', async () => {
  const { turn, ports, calls } = fixture()
  ports.wait = async () => { turn.abort() }
  expect(await prepareDiscovery(session, request, turn.signal, ports)).toBe(request)
  expect(calls.filter(call => call.startsWith('paper '))).toHaveLength(1)
})

test('a timed-out first index is not retried on the second angle, respecting the fallback start interval', async () => {
  // Keep cold module loading out of the simulated transport's 100 ms budget.
  await import('fast-xml-parser')
  const { turn, ports } = fixture()
  const starts: [string, number][] = []
  let now = 100_000
  const transport = async (url: string, init: RequestInit) => {
    const host = new URL(url).hostname
    starts.push([host, now])
    if (host === 'api.crossref.org') {
      return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
    }
    now += 620
    const i = starts.length
    return new Response('<feed><entry><id>https://arxiv.org/abs/2501.0000' + i + '</id>' +
      '<title>Soil moisture and drought temperature evaluation ' + i + '</title></entry></feed>')
  }
  ports.papers = (term, signal, followUp) => discoverPapers(term, signal, { transport, now: () => now, timeoutMs: 100, followUp })
  ports.wait = async ms => { now += ms }
  const data = readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
  expect(starts).toEqual([['api.crossref.org', 100_000], ['export.arxiv.org', 100_000], ['export.arxiv.org', 103_000]])
  expect(data.searches.map(s => s.status)).toEqual(['ok', 'ok'])
  expect(data.papers.map(p => p.matches)).toEqual([[0], [1]])
  expect(JSON.stringify(data)).not.toContain('followUp')
  // Scope the preference to one turn. A later turn must be free to try the primary again.
  await discoverPapers('drought', turn.signal, { transport, now: () => now, timeoutMs: 8 })
  expect(starts[3]?.[0]).toBe('api.crossref.org')
})

test('a deadline while waiting for the second angle retains the first and reports missing coverage', async () => {
  const { turn, ports, calls } = fixture()
  ports.wait = async () => { throw new DOMException('Timed out', 'TimeoutError') }
  const data = readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
  expect(data.searches.map(s => s.status)).toEqual(['ok', 'network'])
  expect(data.searches[1]?.query).not.toBe(data.searches[0]?.query)
  expect(data.papers.map(p => p.matches)).toEqual([[0]])
  expect(calls.filter(call => call.startsWith('paper '))).toHaveLength(1)
})

test('withdrawing the paper grant during the wait removes earlier candidates and never starts a second call', async () => {
  const { turn, ports, paperGrant, calls } = fixture()
  ports.wait = async () => { paperGrant.abort() }
  const data = readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
  expect(data.searches).toEqual([{ status: 'unavailable' }])
  expect(data.papers).toEqual([])
  expect(data.github.status).toBe('ok')
  expect(calls.filter(call => call.startsWith('paper '))).toHaveLength(1)
})

test('repeating one public plan during the actual index cooldown reuses both completed angles and repositories', async () => {
  const { runtime, state } = fixtureRuntime()
  const { ports: base, turn } = fixture()
  const start = state.time
  let grants = 0
  const hosts: string[] = []
  state.override = () => Response.json({ total_count: 1, incomplete_results: false, items: [
    { ...repo, html_url: 'https://github.com/' + repo.full_name, license: null },
  ] })
  const transport = async (url: string) => {
    const host = new URL(url).hostname
    hosts.push(host)
    return host === 'api.crossref.org' ? Response.json({ message: { items: [
      { DOI: '10.5555/work', title: ['Soil moisture, drought and temperature evaluation'] },
    ] } }) : new Response('<feed/>')
  }
  const ports = {
    now: runtime.now,
    grant: (...args: Parameters<DiscoveryPorts['grant']>) => { grants++; return base.grant(...args) },
    wait: async (ms: number) => { state.time += ms },
    papers: (query: string, signal: AbortSignal) => discoverPapers(query, signal, { transport, now: runtime.now }),
    repositories: (query: string, signal: AbortSignal) => discoverRepositories(query, signal, runtime),
  }
  const run = async () => readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
  const first = await run()
  expect(first.searches.map(row => row.status)).toEqual(['ok', 'ok'])
  expect(first.github.status).toBe('ok')
  expect(await run()).toEqual(first)
  expect(grants).toBe(4)
  expect(hosts).toEqual(['api.crossref.org', 'api.crossref.org'])
  expect(state.requests).toHaveLength(1)
  state.time = start + 2050
  expect(await run()).toEqual(first)
  expect(hosts).toHaveLength(4)
  expect(state.requests).toHaveLength(1)
  state.time = start + 6000
  expect(await run()).toEqual(first)
  expect(hosts).toHaveLength(6)
  expect(state.requests).toHaveLength(2)
})

test('one cancelled discovery caller does not abort its peer or start another public request', async () => {
  const { ports, calls, turn } = fixture()
  const second = new AbortController()
  const pending = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  const papers = ports.papers
  const repositories = ports.repositories
  ports.papers = async (query, signal) => {
    signals.push(signal)
    await pending.promise
    return papers(query, signal)
  }
  ports.repositories = async (query, signal) => {
    signals.push(signal)
    await pending.promise
    return repositories(query, signal)
  }
  const first = prepareDiscovery(session, request, turn.signal, ports)
  const other = prepareDiscovery(session, request, second.signal, ports)
  await new Promise<void>(resolve => setImmediate(resolve))
  turn.abort()
  expect(await first).toBe(request)
  expect(signals).toHaveLength(2)
  expect(signals.some(signal => signal.aborted)).toBeFalse()
  pending.resolve()
  const index = readResearchIndex(await other)!
  expect(index.papers[0]?.matches).toEqual([0, 1])
  expect(index.github.status).toBe('ok')
  expect(calls).toHaveLength(3)
})

function completeFixture() {
  const f = fixture()
  const { papers, repositories } = f.ports
  f.ports.now = () => 5000
  f.ports.papers = async (...args) => {
    const data = await papers(...args)
    return { ...data, items: data.items.slice(0, 1) }
  }
  f.ports.repositories = async (...args) => {
    const data = await repositories(...args)
    return { ...data, items: data.items.slice(0, 1) }
  }
  return f
}

test('discovery reuse is isolated by session, active lease, adapter instance, and the exact public plan', async () => {
  const { ports, turn, calls, paperGrant, githubGrant } = completeFixture()
  let papers = paperGrant
  ports.grant = async (_, module) => module === 'papers' ? papers.signal : githubGrant.signal
  const run = (id = session, source = ports, text = request) => prepareDiscovery(id, text, turn.signal, source)
  const first = await run()
  const sameTopic = withResearchGuidance(question + ' 站号 ZX90213')
  const repeated = await run(session, ports, sameTopic)
  expect(readResearchIndex(repeated)).toEqual(readResearchIndex(first))
  expect(stripResearchGuidance(repeated).content).toContain('ZX90213')
  expect(calls).toHaveLength(3)
  await run('other-session')
  await run(session, { ...ports })
  expect(calls).toHaveLength(9)
  const changed = readResearchIndex(await run(session, ports, withResearchGuidance(question + ' 解释机制。')))!
  expect(changed.searches[1]?.query).toContain('mechanism')
  expect(calls).toHaveLength(11)
  paperGrant.abort()
  papers = new AbortController()
  await run()
  expect(calls).toHaveLength(13)
  ports.papers = async () => ({ status: 'empty', items: [] })
  githubGrant.abort()
  const closed = readResearchIndex(await run())!
  expect(closed.github.status).toBe('unavailable')
  expect(closed.repositories).toEqual([])
  expect(closed.searches.map(item => item.status)).toEqual(['empty', 'empty'])
  expect(calls.join(' ')).not.toContain('ZX90213')
})

test('a failed angle, empty response, quota or failure-driven route cannot become a fresh successful search', async () => {
  for (const status of ['network', 'rate', 'poll', 'empty', 'unavailable', 'fallback'] as const) {
    const { ports, turn } = completeFixture()
    const { papers, repositories } = ports
    let healthy = false
    const seen: boolean[] = []
    ports.papers = async (query, active, route) => {
      seen.push(!!route)
      if (!healthy && status === 'fallback' && !route) {
        return { ...await papers(query, active), followUp: { skipCrossref: 'network', waitMs: 0 } }
      }
      if (!healthy && status !== 'fallback' && seen.length === 2) return { status, items: [] }
      return papers(query, active)
    }
    ports.repositories = async (query, signal) => healthy ? repositories(query, signal)
      : { status: status === 'fallback' ? 'rate' : status, items: [] }
    const run = async () => readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
    const first = await run()
    expect(first.searches[1]?.status).toBe(status === 'fallback' ? 'ok' : status)
    healthy = true
    const next = await run()
    expect(next.searches.map(item => item.status)).toEqual(['ok', 'ok'])
    expect(next.github.status).toBe('ok')
    expect(seen).toEqual([false, status === 'fallback', false, false])
  }
})

test('a replacement adapter cannot contribute to or reuse a two-angle search already in flight', async () => {
  const { ports, turn } = completeFixture()
  const replacement: DiscoveryPorts['papers'] = async () => ({ status: 'ok', items: [indexed('10.5555/new')] })
  ports.wait = async () => { ports.papers = replacement }
  const run = async () => readResearchIndex(await prepareDiscovery(session, request, turn.signal, ports))!
  expect((await run()).papers).toMatchObject([{ doi: '10.5555/soil', matches: [0, 1] }])
  expect((await run()).papers).toMatchObject([{ doi: '10.5555/new', matches: [0, 1] }])
})

test('leaving the final waiter aborts both indexes and a late response cannot satisfy a new turn', async () => {
  const { ports, turn } = completeFixture()
  const other = new AbortController()
  const late = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  const { papers, repositories } = ports
  let blocked = true
  ports.papers = async (query, signal) => {
    if (!blocked) return papers(query, signal)
    signals.push(signal)
    await late.promise
    return { status: 'ok', items: [indexed('10.5555/late')] }
  }
  ports.repositories = async (query, signal) => {
    if (!blocked) return repositories(query, signal)
    signals.push(signal)
    await late.promise
    return { status: 'empty', items: [] }
  }
  const a = prepareDiscovery(session, request, turn.signal, ports)
  const b = prepareDiscovery(session, request, other.signal, ports)
  await new Promise<void>(resolve => setImmediate(resolve))
  other.abort()
  expect(signals).toHaveLength(2)
  expect(signals.every(signal => !signal.aborted)).toBeTrue()
  turn.abort()
  expect(signals.every(signal => signal.aborted)).toBeTrue()
  expect(await Promise.all([a, b])).toEqual([request, request])
  blocked = false
  const fresh = await prepareDiscovery(session, request, new AbortController().signal, ports)
  late.resolve()
  expect(readResearchIndex(fresh)?.papers[0]?.doi).toBe('10.5555/soil')
  expect(await prepareDiscovery(session, request, new AbortController().signal, ports)).toBe(fresh)
})
