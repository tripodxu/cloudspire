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
    record('one', query), ...Array.from({ length: 5 }, (_, i) => record('other' + i, 'Ocean temperature ' + i)),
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
    atom('2309.32345v1', 'Ocean circulation and temperature'),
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

test('rank matching editions before choosing a representative without borrowing a sibling abstract or DOI', async () => {
  const abstract = 'Regional precipitation is measured independently using gauges.'
  const draft = atom('2309.12345v1', 'Radar observations', '<arxiv:doi>10.1234/journal</arxiv:doi>')
  const revision = atom('2309.12345v2', 'Radar observations').replace('Not a full text', abstract)
  for (const entries of [[draft, revision], [revision, draft]]) {
    const result = await discoverPapers('radar precipitation', signal, {
      transport: async url => url.includes('crossref') ? rows() : feed(...entries),
    })
    expect(result.items).toMatchObject([{ arxiv: '2309.12345v2', url: 'https://arxiv.org/abs/2309.12345v2', abstract }])
    expect(result.items[0]).not.toHaveProperty('doi')
  }
})

test('a resolver DOI cannot change the explicit arXiv revision of an index entry', async () => {
  const entry = (id: string, suffix: string) => atom(id, query, '<arxiv:doi>10.48550/arXiv.' + suffix + '</arxiv:doi>')
  const result = await discoverPapers(query, signal, {
    transport: async url => url.includes('crossref') ? rows() : feed(
      entry('2309.12345v2', '2309.12345v1'), entry('2309.22345v2', '2309.22345'),
      entry('2309.32345v2', '2309.32345v2'), entry('2309.42345v1', '2309.52345'),
    ),
  })
  expect(result.items.map(row => row.arxiv)).toEqual(['2309.22345v2', '2309.32345v2'])
})

test('different explicit revisions can be retitled, but conflicting names for one revision remain unresolved', async () => {
  const result = await discoverPapers(query, signal, { transport: async url => url.includes('crossref') ? rows() : feed(
    atom('2309.12345v1', 'Upper ocean measurements'), atom('2309.12345v2', query),
    atom('2309.22345v1', 'Upper ocean measurements'), atom('2309.22345v1', query),
    atom('2309.32345', 'Upper ocean measurements'), atom('2309.32345v1', query),
  ) })
  expect(result.items.map(row => row.arxiv)).toEqual(['2309.12345v2'])
})

test('Chinese title wrapping preserves the same DOI without equating distinct words or numeric signs', async () => {
  const result = await discoverPapers('台风暴雨', signal, { transport: async () => rows(
    record('valid', '台风暴雨的结构'), record('VALID', '台风\n暴雨的结构'),
    record('different', '台风暴雨的结构'), record('different', '暴雨台风的结构'),
    record('sign', '台风暴雨变化 +2'), record('sign', '台风暴雨变化 -2'),
    record('other', '台风暴雨的结构'),
  ) })
  expect(result.items.map(row => row.doi)).toEqual(['10.1234/valid', '10.1234/other'])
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

test('a follow-up angle improves the ordering but cannot replace the actual subject', async () => {
  for (const angle of ['uncertainty', 'mechanism', 'evaluation']) {
    const response = await discoverPapers('monsoon ' + angle, signal, { transport: async () => rows(
      record('noise', 'Clinical ' + angle + ' in surgery'),
      record('subject', 'Seasonal changes in the Asian monsoon'),
      record('angle', 'Monsoon onset and its ' + angle),
      { ...record('lead', 'Assessing ' + angle), abstract: 'We investigate monsoon rainfall using observations.' },
      { ...record('absent', 'Protein structure'), abstract: 'The ' + angle + ' remains poorly constrained.' },
    ) })
    expect(response.items.map(item => item.doi)).toEqual(['10.1234/angle', '10.1234/subject', '10.1234/lead'])
  }
  const narrow = await discoverPapers('uncertainty', signal, { transport: async () =>
    rows(record('single', 'Quantifying uncertainties in an estimate')) })
  expect(narrow.items[0]?.doi).toBe('10.1234/single')
})

test('a compound query requires more than one isolated keyword and keeps partial or synonymous matches', async () => {
  const query = 'radar precipitation nowcasting'
  const result = await discoverPapers(query, signal, { transport: async url => {
    expect(new URL(url).searchParams.get('query.title')).toBe(query)
    return rows(record('antenna', 'Radar radar and radar antennas'), record('chemistry', 'Protein precipitation'),
      record('finance', 'Inflation nowcasting'), record('partial', 'Radar estimates of rainfall'),
      { ...record('lead', 'A new radar network'), abstract: 'Regional precipitation maps are evaluated in a field campaign.' },
      record('all', 'Rainfall nowcasting using weather radar'),
      { ...record('blocked', 'Radar processing'), abstract: '<script>precipitation nowcasting by radar</script>' },
    )
  } })
  expect(result.items.map(item => item.doi)).toEqual(['10.1234/all', '10.1234/partial', '10.1234/lead'])
  expect(result.items[2]).toMatchObject({ source: 'crossref', abstract: expect.stringContaining('precipitation') })
  expect(result.items[2]).not.toHaveProperty('quote')
})

test('recognized abbreviations and synonyms work in either direction without requiring an exact title phrase', async () => {
  for (const [query, title] of [
    ['sea surface temperature evaluation', 'An SST evaluation from observations'],
    ['SST uncertainty', 'Sea surface temperature trends'],
    ['tropical cyclone mechanism', 'A mechanism for typhoon intensification'],
    ['rainfall', 'Precipitation over land'],
    ['weather prediction', 'An NWP comparison'],
  ] as const) {
    const result = await discoverPapers(query, signal, { transport: async url => url.includes('crossref')
      ? rows(record('noise', 'Mechanism and evaluation for alloys'), record('relevant', title)) : feed() })
    expect(result.items.map(item => item.doi), query).toEqual(['10.1234/relevant'])
  }
})

test('off-topic results do not block a relevant fallback or become bibliographic evidence', async () => {
  const calls: string[] = []
  const result = await discoverPapers('drought evaluation', signal, { transport: async url => {
    calls.push(url)
    return url.includes('crossref') ? rows(record('noise', 'Evaluation of machine translation'))
      : feed(atom('2309.55555', 'Evaluation of language models'), atom('2309.44444', 'Droughts and crop yield'))
  } })
  expect(calls).toHaveLength(2)
  expect(result.items.map(item => item.arxiv)).toEqual(['2309.44444'])
})

test('a single named physical quantity keeps its distinguishing qualifier even through an abbreviation', async () => {
  const result = await discoverPapers('sea surface temperature evaluation', signal, { transport: async () => rows(
    record('land', 'Evaluation of land surface temperature'),
    record('sea', 'Regional SST evaluation'),
    record('reordered', 'Observations of temperature at the sea surface'),
    { ...record('other', 'An evaluation'), abstract: 'We measured the land surface temperature at ten locations.' },
  ) })
  expect(result.items.map(item => item.doi)).toEqual(['10.1234/sea', '10.1234/reordered'])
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

test('an index containing only contradictory records is unavailable even if the other index found nothing', async () => {
  for (const malformed of ['crossref', 'arxiv']) {
    const result = await discoverPapers(query, signal, { transport: async url => url.includes('crossref')
      ? malformed === 'crossref' ? rows({ ...record('one', query), URL: 'https://doi.org/10.1234/two' }) : rows()
      : malformed === 'arxiv' ? feed(atom('2309.12345v2', query, '<arxiv:doi>10.48550/arXiv.2309.12345v1</arxiv:doi>')) : feed(),
    })
    expect(result).toEqual({ status: 'unavailable', items: [] })
  }
  const excluded = await discoverPapers(query, signal, { transport: async url => url.includes('crossref')
    ? rows({ ...record('data', query), type: 'dataset' }) : feed() })
  expect(excluded).toEqual({ status: 'empty', items: [] })
})

test('a local fallback spacing guard never changes a primary network error into a provider rate limit', async () => {
  let time = 5000
  const calls: string[] = []
  const options = { now: () => time, transport: async (url: string) => {
    calls.push(new URL(url).hostname)
    if (url.startsWith('https://api.crossref.org')) throw Error('Disconnected')
    return feed(atom('2401.00001', query))
  } }
  expect((await discoverPapers(query, signal, options)).status).toBe('ok')
  time += 1100
  expect((await discoverPapers(query, signal, options)).status).toBe('network')
  expect(calls).toEqual(['api.crossref.org', 'export.arxiv.org', 'api.crossref.org'])
})

test('a real Retry-After survives an empty second angle and the preference never bypasses either clock', async () => {
  let now = 100_000
  const hosts: string[] = []
  const options = { now: () => now, transport: async (url: string) => {
    hosts.push(new URL(url).hostname)
    if (hosts.length === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '12' } })
    return hosts.length === 2 ? feed(atom('2401.00001', query)) : feed()
  } }
  const first = await discoverPapers(query, signal, options)
  expect(first.status).toBe('ok')
  const followUp = () => discoverPapers(query + ' uncertainty', signal, { ...options, followUp: first.followUp })
  now += 2999
  expect((await followUp()).status).toBe('rate')
  expect(hosts).toHaveLength(2)
  now++
  expect(await followUp()).toEqual({ status: 'rate', retryAt: 112_000, items: [] })
  expect(hosts).toEqual(['api.crossref.org', 'export.arxiv.org', 'export.arxiv.org'])
})

test('when both indexes are locally paced, discovery reports the start window without claiming an upstream limit', async () => {
  const options = { now: () => 100_000, transport: async (url: string) =>
    url.startsWith('https://api.crossref.org/') ? rows() : feed() }
  expect((await discoverPapers(query, signal, options)).status).toBe('empty')
  expect(await discoverPapers(query, signal, options)).toEqual({ status: 'poll', items: [], retryAt: 101_000 })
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
