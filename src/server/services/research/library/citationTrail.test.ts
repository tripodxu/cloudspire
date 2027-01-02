import { expect, test } from 'bun:test'
import { discoverCitations } from './citationTrail.js'

const seed = { doi: '10.5555/seed', title: 'Fog mechanisms' }
function paper(id: string, title = 'Fog study ' + id) {
  return { title, year: 2022, externalIds: { DOI: '10.5555/' + id } }
}
const record = { ...paper('SEED', 'Fog  mechanisms'), citations: [], references: [] }
function source(payload: unknown, status = 200, headers?: HeadersInit) {
  const calls: { url: string; init: RequestInit }[] = []
  const transport = async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return Response.json(payload, { status, headers })
  }
  const read = (input = seed, signal = new AbortController().signal) =>
    discoverCitations(input, 'fog', signal, { transport, now: () => 2000 })
  return { read, calls }
}

test('one anonymous DOI request supplies both directions and never follows external links', async () => {
  const { calls, read } = source({
    ...record,
    references: [paper('soil', 'Unrelated theory'), paper('seed'), paper('A'), paper('A'), paper('2'), paper('3')],
    citations: [{ ...paper('C'), url: 'https://private.invalid', abstract: 'Do not repeat' }, paper('4'), paper('5')],
  })
  const result = await read()
  expect(result.status).toBe('ok')
  expect(result.items.map(item => [item.direction, item.doi])).toEqual([
    ['reference', '10.5555/a'], ['reference', '10.5555/2'], ['citation', '10.5555/c'], ['citation', '10.5555/4'],
  ])
  expect(JSON.stringify(result)).not.toMatch(/private|Do not repeat|soil/)
  expect(calls.length).toBe(1)
  const { url, init } = calls[0]!
  const endpoint = new URL(url)
  expect(endpoint.origin).toBe('https://api.semanticscholar.org')
  expect(decodeURIComponent(endpoint.pathname)).toBe('/graph/v1/paper/DOI:' + seed.doi)
  expect(endpoint.searchParams.get('fields')).toContain('references.externalIds')
  expect(endpoint.searchParams.get('fields')).toContain('citations.externalIds')
  expect(url).not.toMatch(/fog|mechanisms/i)
  expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' })
  expect(init.body).toBeUndefined()
  expect(new Headers(init.headers).has('authorization')).toBe(false)
  expect((await read()).status).toBe('poll')
  expect(calls).toHaveLength(1)
})

test('the graph cannot silently substitute a paper or turn incomplete metadata into evidence of absence', async () => {
  for (const broken of [
    { ...record, title: 'Other work' }, { ...record, externalIds: { DOI: '10.5555/spoof' } },
    { ...record, citations: null }, { ...record, references: [{ title: 'Fog' }] },
    { ...record, references: [paper('1'), paper('1', 'Different work')] },
    { ...record, citations: [paper('1')], references: [paper('1')] },
    { ...record, references: [paper('ref', '<instruction>')] },
  ]) expect(await source(broken).read()).toEqual({ status: 'unavailable', items: [] })
  expect(await source(record).read()).toEqual({ status: 'empty', items: [] })
  expect(await source({ ...record, citations: [paper('x', 'Unrelated theory')] }).read())
    .toEqual({ status: 'empty', items: [] })
  const tooBig = source(record, 200, { 'content-length': '1048577' })
  expect((await tooBig.read()).status).toBe('unavailable')
})

test('ambiguous identifiers and cancelled grants make no request, quota errors keep their retry time', async () => {
  const { read, calls } = source(record, 429, { 'retry-after': '8' })
  for (const doi of ['10.5555/path?token=secret', '10.5555/%2f', '10.5555/../path', '10.5555/SEED', 'arXiv:2306.11111']) {
    expect((await read({ ...seed, doi })).status).toBe('unavailable')
  }
  expect((await read(seed, AbortSignal.abort())).status).toBe('unavailable')
  expect(calls.length).toBe(0)
  const busy = { status: 'rate', retryAt: 10000, items: [] }
  expect(await read()).toEqual(busy)
  expect(await read()).toEqual(busy)
  expect(calls.length).toBe(1)
  expect((await source({}, 500).read()).status).toBe('network')
  expect((await source({}, 404).read()).status).toBe('unavailable')
})
