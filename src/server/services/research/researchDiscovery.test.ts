import { expect, test } from 'bun:test'
import { readResearchIndex, stripResearchGuidance, withResearchGuidance } from '../../../shared/researchRequest.js'
import { prepareDiscovery, type DiscoveryPorts } from './researchDiscovery.js'
import type { DiscoveredPaper } from './library/discover.js'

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
