import { expect, it, vi } from 'vitest'
import { discoverLocal } from './localDiscovery'

const signal = () => new AbortController().signal

// The local catalog is a literal search. A ranking-only change would be
// unable to recover a record which never matched the request on the wire.
function index(titles: string[]) {
  const queries: string[] = []
  const records = titles.map((title, i) => ({ id: 'id-' + i, citation: { title } }))
  const post = async <T>(_action: string, input: unknown) => {
    const { query } = input as { query: string }
    queries.push(query)
    return { records: records.filter(row => row.citation.title.toLowerCase().includes(query)), incomplete: false } as T
  }
  return { queries, sources: { papers: { post, signal: signal() }, currentGitHub: () => false } }
}

it('finds translated records through limited literal lookups in both directions, counting concepts once', async () => {
  const english = index(['Rainfall and precipitation', 'Rainfall with sea surface temperature', 'Assistant training', 'SST and rainfall'])
  const en = await discoverLocal(english.sources, '研究海表温度与降水', signal())
  expect(en.papers.items.map(item => item.id)).toEqual(['id-1', 'id-3', 'id-0'])
  const chinese = index(['海温', '降水与海表温度', '降水'])
  const zh = await discoverLocal(chinese.sources, 'Compare SSt and rainfall', signal())
  expect(zh.papers.items[0]?.title).toBe('降水与海表温度')
  expect(zh.papers.items).toHaveLength(2)
  for (const queries of [chinese.queries, english.queries]) {
    expect(queries.length).toBeLessThanOrEqual(4)
    expect(new Set(queries).size).toBe(queries.length)
  }
})

it('honors quoted literals over inferred phrases and does not match abbreviations inside identifiers', async () => {
  const { sources, queries } = index(['Rainfall', 'Precipitation', '降水', 'SST', 'ASST'])
  const exact = await discoverLocal(sources, '研究海温与「rainfall」', signal(), 'sea surface temperature precipitation')
  expect(queries).toEqual(['rainfall'])
  expect(exact.papers.items.map(row => row.title)).toEqual(['Rainfall'])
  const acronym = await discoverLocal(sources, 'SSt', signal())
  expect(acronym.papers.items.map(row => row.title)).toEqual(['SST'])
  const long = index(['Temperature observations', 'Sea surface temperature', '海表温度', 'Rainfall'])
  const narrowed = await discoverLocal(long.sources, 'sea surface temperature', signal())
  expect(narrowed.papers.items.map(row => row.title)).toEqual(['Sea surface temperature', '海表温度'])
})

it('skips excluded indexes and keeps genuine Boolean conditions unavailable', async () => {
  const { sources, queries } = index(['Rainfall'])
  const currentGitHub = vi.fn(() => true)
  const request = vi.fn(() => ({ subscriptions: [] }))
  const both = { ...sources, github: { request: async <T>() => request() as T }, currentGitHub }
  const excluded = { status: 'excluded', items: [], incomplete: false }
  for (const question of ['只用论文研究降水', '研究降水，不查 GitHub', 'Rainfall, do not use GitHub']) {
    const result = await discoverLocal(both, question, signal())
    expect(result.repositories).toEqual(excluded)
    expect(result.papers.status).toBe('ok')
  }
  expect(currentGitHub).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
  expect(queries).not.toContain('github')
  queries.length = 0
  const repo = await discoverLocal(both, '只要仓库，分析降水', signal())
  expect(repo.papers).toEqual(excluded)
  expect(repo.repositories.status).toBe('empty')
  expect(request).toHaveBeenCalledTimes(1)
  const neither = await discoverLocal(both, '不查论文，不查 GitHub，分析降水', signal())
  expect(neither).toEqual({ papers: excluded, repositories: excluded })
  const restricted = await discoverLocal(both, 'papers only, rainfall NOT snow', signal())
  expect(restricted.papers.status).toBe('unavailable')
  expect(restricted.repositories).toEqual(excluded)
  expect(queries).toEqual([])
  expect(request).toHaveBeenCalledTimes(1)
})

it('limits each index, ranks multiple matched terms higher and returns no attachment or label metadata', async () => {
  const records = Array.from({ length: 7 }, (_, i) => ({
    id: 'id-' + i, citation: { title: 'Rainfall ' + i, authors: ['Some author'] }, attachments: [{ name: 'secret.pdf' }],
  }))
  records[6]!.citation.title = 'Rainfall and evaporation'
  const lookup = vi.fn(() => ({ records, incomplete: false, next: 7 }))
  const post = async <T>() => lookup() as T
  const result = await discoverLocal({
    papers: { post, signal: signal() }, currentGitHub: () => false,
  }, 'rainfall evaporation snowpack pressure humidity radiation', signal())
  expect(lookup).toHaveBeenCalledTimes(4)
  expect(result.papers.incomplete).toBe(true)
  expect(result.papers.items).toHaveLength(5)
  expect(result.papers.items[0]).toEqual({ id: 'id-6', title: 'Rainfall and evaporation' })
  expect(JSON.stringify(result)).not.toMatch(/secret|Some author/)
  expect(result.repositories.status).toBe('unavailable')
})

it('discards stale GitHub matches when the subscription changes while reading cached events', async () => {
  const sub = { id: 's', active: true, frozen: false, target: { kind: 'repository', value: 'lab/wind-model' },
    repo: 'lab/wind-model', repoId: 'r', lastSuccess: 1, gaps: [] }
  let generation = 0
  const request = async <T>(action: string) => (action === 'subscriptions'
    ? { subscriptions: [{ ...sub, generation: generation++ }] }
    : { events: [], more: false, incomplete: false }) as T
  const result = await discoverLocal({ github: { request }, currentGitHub: () => true }, 'wind model', signal())
  expect(result.repositories).toEqual({ status: 'unavailable', items: [], incomplete: true })
})

it('never switches a local lookup into a private credential check, even mid-turn', async () => {
  let allowed = true
  const lookup = vi.fn(() => {
    allowed = false
    return { subscriptions: [{ id: 's', active: true, frozen: false, target: { kind: 'repository', value: 'lab/wind' },
      repoId: 'r', generation: 1, lastSuccess: 1, gaps: [] }] }
  })
  const request = async <T>() => lookup() as T
  const result = await discoverLocal({ github: { request }, currentGitHub: () => allowed }, 'wind', signal())
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(result.repositories.status).toBe('unavailable')
})
