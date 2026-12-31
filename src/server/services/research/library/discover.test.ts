import { expect, test } from 'bun:test'
import { discoverPapers } from './discover.js'

const query = 'Ocean surface temperature'
const signal = new AbortController().signal
const record = (id: string, title: string) => ({
  DOI: '10.1234/' + id, URL: 'https://doi.org/10.1234/' + id, title: [title], type: 'journal-article',
  author: [{ given: 'A', family: 'Researcher' }], issued: { 'date-parts': [[2024, 1, 1]] },
  abstract: 'Unverified JATS', link: [{ URL: 'https://untrusted.invalid/private' }],
})
const rows = (...items: unknown[]) => Response.json({ status: 'ok', message: { items } })
const atom = (id: string, title: string, extra = '') =>
  '<entry><id>http://arxiv.org/abs/' + id + '</id><title>' + title + '</title>' +
  '<author><name>A. Example</name></author><published>2023-09-27T00:00:00Z</published>' +
  '<summary>Not a full text</summary>' + extra + '</entry>'
const feed = (...entries: string[]) => new Response('<feed xmlns="http://www.w3.org/2005/Atom" ' +
  'xmlns:arxiv="http://arxiv.org/schemas/atom">' + entries.join('') + '</feed>')

test('discovery rejects private, malformed or multi-line input before dispatching any request', async () => {
  let calls = 0
  const transport = async () => { calls++; return rows() }
  for (const invalid of ['', ' ', '二', '1234', 'a'.repeat(221), 'ocean\nsurface', 'secret\u0000key',
    '/home/work/file.nc', 'C:\\Users\\name\\private.pdf', 'file:///tmp/a', 'lab.xlsx', 'project.nc4',
    'me@example.org', 'https://example.org/private', 'ocean test.org', 'www.example.com',
    'token=private', 'Bearer ABCDEF12345678', 'api_key 123456789012345', 'sk-ant-secret123456789',
    'ghp_1234567890abcdef', 'OPENAI_API_KEY test123', '实验室.测试', 'urn：private', 'ｈｔｔｐｓ：／／private', '第一个；第二个']) {
    expect(await discoverPapers(invalid, signal, { transport }), invalid).toEqual({ status: 'invalid', items: [] })
  }
  expect(await discoverPapers(query, AbortSignal.abort(), { transport })).toEqual({ status: 'unavailable', items: [] })
  expect(calls).toBe(0)
})

test('one anonymous Crossref search returns at most five ranked works with consistent identifiers and no full text', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const result = await discoverPapers(' Ocean   surface temperature ', signal, { transport: async (url, init) => {
    calls.push({ url, init })
    return rows(
      record('one', 'Surface wind measurements'), record('OTHER', 'Software algorithms'),
      { ...record('bad', query), DOI: 'no identifier' }, { ...record('wrong', query), URL: 'https://doi.org/10.1234/else' },
      record('empty', '  '), record('html', '<script>ocean</script>'),
      record('Top', query), record('TOP', query), record('twin', query),
      { ...record('data', query + ' files'), type: 'dataset' },
      ...Array.from({ length: 6 }, (_, i) => record('i' + i, 'Surface temperature comparison ' + i)),
    )
  } })
  expect(calls).toHaveLength(1)
  const request = new URL(calls[0]!.url)
  expect(request.origin + request.pathname).toBe('https://api.crossref.org/works')
  expect(request.searchParams.get('query.title')).toBe(query)
  expect(request.searchParams.has('mailto')).toBeFalse()
  expect(calls[0]!.init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' })
  expect(calls[0]!.init.body).toBeUndefined()
  expect(new Headers(calls[0]!.init.headers).has('authorization')).toBeFalse()
  expect(result.status).toBe('ok')
  expect(result.items).toHaveLength(5)
  expect(result.items[0]).toEqual({
    title: query, doi: '10.1234/top', url: 'https://doi.org/10.1234/top', authors: ['Researcher, A'], year: 2024, source: 'crossref',
  })
  expect(result.items[1]?.doi).toBe('10.1234/twin')
  expect(result.items.slice(2).every(item => item.doi?.startsWith('10.1234/i'))).toBeTrue()
  expect(JSON.stringify(result.items)).not.toMatch(/Unverified|untrusted|private/)
})

test('a conflicting title disqualifies the whole DOI before matching terms or limiting results', async () => {
  const result = await discoverPapers(query, signal, { transport: async () => rows(
    record('one', query), ...Array.from({ length: 5 }, (_, i) => record('other' + i, 'Ocean ' + i)),
    record('ONE', 'Completely unrelated title'),
  ) })
  expect(result.items.map(item => item.doi)).toEqual(
    Array.from({ length: 5 }, (_, i) => '10.1234/other' + i))
  const conflict = await discoverPapers(query, signal, { transport: async url => url.includes('crossref')
    ? rows(record('same', 'Ocean change +2'), record('same', 'Ocean change -2')) : feed() })
  expect(conflict).toEqual({ status: 'unavailable', items: [] })
})

test('a journal DOI and an arXiv revision cannot bridge conflicting records into a ranked lead', async () => {
  const result = await discoverPapers(query, signal, { transport: async url => url.includes('crossref') ? rows() : feed(
    atom('2309.12345v1', query),
    atom('2309.32345v1', 'Ocean circulation'),
    atom('2309.12345v2', 'Different title', '<arxiv:doi>10.1234/journal</arxiv:doi>'),
    atom('2309.12345v3', query, '<arxiv:doi>10.1234/journal</arxiv:doi>'),
  ) })
  expect(result.items.map(item => item.arxiv)).toEqual(['2309.32345v1'])
})

test('retains an actual edition with both identifiers when an earlier hit only carried a preprint ID', async () => {
  const result = await discoverPapers(query, signal, { transport: async url => url.includes('crossref') ? rows() : feed(
    atom('2309.12345v1', query),
    atom('2309.12345v2', query, '<arxiv:doi>10.1234/journal</arxiv:doi>'),
    atom('2309.32345v1', 'Ocean average', '<arxiv:doi>10.1234/first</arxiv:doi>'),
    atom('2309.32345v1', 'Ocean average', '<arxiv:doi>10.1234/second</arxiv:doi>'),
  ) })
  expect(result.items).toMatchObject([{
    arxiv: '2309.12345v2', doi: '10.1234/journal', url: 'https://arxiv.org/abs/2309.12345v2',
  }])
  expect(result.items).toHaveLength(1)
})

test('empty primary discovery can fall back to arXiv, retaining a verified version and ignoring foreign IDs', async () => {
  const calls: string[] = []
  const result = await discoverPapers(query, signal, { transport: async url => {
    calls.push(url)
    if (calls.length === 1) return rows()
    return feed(atom('2309.12345v2', query, '<arxiv:doi>10.1234/EXAMPLE</arxiv:doi>'),
      atom('2309.12345v1', query), atom('2309.82345', 'Ocean variation').replace('arxiv.org', 'untrusted.invalid'),
      atom('bad', 'Surface variation'), atom('2309.22345', 'Ocean tides', '<arxiv:doi>10.48550/arXiv.2309.12345</arxiv:doi>'))
  } })
  expect(calls).toHaveLength(2)
  const second = new URL(calls[1]!)
  expect(second.origin + second.pathname).toBe('https://export.arxiv.org/api/query')
  expect(second.searchParams.get('search_query')).toContain('all:')
  expect(result).toEqual({ status: 'ok', items: [{
    title: query, arxiv: '2309.12345v2', url: 'https://arxiv.org/abs/2309.12345v2', doi: '10.1234/example',
    authors: ['A. Example'], year: 2023, source: 'arxiv',
  }] })
})

test('abstracts remain bounded, attributed leads; markup, entities and scripts cannot supply extra data', async () => {
  const summary = '<jats:abstract><jats:p>Observed <jats:italic>ocean</jats:italic> temperatures &amp; pressure.</jats:p>' +
    '<jats:p>The remaining uncertainties are reported separately.</jats:p></jats:abstract>'
  const result = await discoverPapers('ocean', signal, { transport: async url => {
    expect(new URL(url).searchParams.get('select')?.split(',')).toContain('abstract')
    return rows(...[summary, '<p>unsafe <script>bad content</script></p>',
      '<!DOCTYPE data [<!ENTITY value "unsafe">]><p>&value;</p>', '<p>Unclosed XML describing seawater',
      '海温测量'.repeat(500)].map((abstract, i) => ({ ...record(String(i), 'Ocean analysis ' + i), abstract })))
  } })
  expect(result.items).toHaveLength(5)
  expect(result.items[0]).toMatchObject({
    source: 'crossref', url: 'https://doi.org/10.1234/0',
    abstract: 'Observed ocean temperatures & pressure. The remaining uncertainties are reported separately.',
  })
  expect(result.items.slice(1, 4).some(item => item.abstract)).toBe(false)
  expect(result.items[4]?.abstract?.length).toBeLessThanOrEqual(1200)
  expect(result.items[4]?.abstract?.endsWith('…')).toBeTrue()
  const statement = 'The archive describes methods and the uncertainty in ocean measurements.'
  const arxiv = await discoverPapers('ocean', signal, { transport: async url => url.includes('crossref')
    ? rows() : feed(atom('2309.32345', 'Ocean coverage').replace('Not a full text', statement)) })
  expect(arxiv.items[0]).toMatchObject({ abstract: statement, source: 'arxiv', url: 'https://arxiv.org/abs/2309.32345' })
})

test('matches Chinese phrases across intervening text and avoids accidental Latin substrings', async () => {
  const chinese = await discoverPapers('台风暴雨', signal, {
    transport: async () => rows(record('cn', '台风登陆后的区域性暴雨')),
  })
  expect(chinese.items[0]?.doi).toBe('10.1234/cn')
  const english = await discoverPapers('rain', signal, {
    transport: async () => rows(record('bad', 'Machine learning training'), record('good', 'Rain over land')),
  })
  expect(english.items.map(item => item.doi)).toEqual(['10.1234/good'])
})

test('both providers back off independently, enforce their start intervals and never retry in the background', async () => {
  let time = Date.UTC(2026, 2, 1)
  let count = 0
  const options = { now: () => time, transport: async () => {
    count++
    if (count === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '6' } })
    if (count === 2) return new Response(null, { status: 503, headers: { 'Retry-After': new Date(time + 12_000).toUTCString() } })
    const response = rows(record('first', query))
    response.headers.set('X-Rate-Limit-Limit', '2')
    response.headers.set('X-Rate-Limit-Interval', '8s')
    return response
  } }
  const lookup = () => discoverPapers(query, signal, options)
  const rate = { status: 'rate', items: [], retryAt: time + 6000 }
  expect(await lookup()).toEqual(rate)
  time += 5999
  expect(await lookup()).toEqual(rate)
  expect(count).toBe(2)
  time++
  expect((await lookup()).status).toBe('ok')
  expect(await lookup()).toEqual({ status: 'rate', items: [], retryAt: time + 4000 })
  expect(count).toBe(3)
})

test('malformed or oversized metadata is discarded and empty results remain distinct from transport failures', async () => {
  for (const bad of [
    () => new Response('not JSON'), () => new Response('<!DOCTYPE feed><feed/>'),
    () => new Response('small', { headers: { 'Content-Length': '1048577' } }),
    () => new Response('测'.repeat(350_000)),
  ]) expect(await discoverPapers(query, signal, { transport: async () => bad() })).toEqual({ status: 'unavailable', items: [] })
  const empty = await discoverPapers('季风降水', signal, { transport: async url =>
    url.startsWith('https://api.crossref.org/') ? rows() : feed() })
  expect(empty).toEqual({ status: 'empty', items: [] })
  expect(await discoverPapers(query, signal, { transport: async () => { throw Error('secret provider details') } }))
    .toEqual({ status: 'network', items: [] })
})

test('abort stops a delayed transport before fallback, and a silent body cannot hold the caller indefinitely', async () => {
  const controller = new AbortController()
  const waiting = Promise.withResolvers<Response>()
  let calls = 0
  const task = discoverPapers(query, controller.signal, { transport: async () => { calls++; return waiting.promise } })
  await Promise.resolve()
  controller.abort()
  waiting.resolve(rows(record('late', query)))
  expect(await task).toEqual({ status: 'unavailable', items: [] })
  expect(calls).toBe(1)
  let cancelled = 0
  const stalled = await discoverPapers(query, signal, { timeoutMs: 10, transport: async () =>
    new Response(new ReadableStream({ cancel: () => { cancelled++ } })) })
  expect(stalled).toEqual({ status: 'network', items: [] })
  expect(cancelled).toBe(2)
})
