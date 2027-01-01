import { expect, test } from 'bun:test'
import { parseBibliography, parseBibliographyRows } from './bibliography.js'
import { fingerprint } from './model.js'
import { pullZotero, syncZotero } from './zoteroSync.js'
import { type Transport } from './zoteroTransport.js'

const token = 'FAKE_SECRET_FOR_THIS_TEST'
const collection = 'ABCD2345'
const first = 'JKLM6789', second = 'MNOP2345'
const library = 'users/123'
const project = 'b'.repeat(64)
const scope = { library, project, token, collection }
const selected = '@article{a,title={Seasonal changes},doi={10.1234/abc},abstract={Must stay local},author={Secret}}'

const version = (n: number) => ({ 'Last-Modified-Version': String(n) })
const reply = (data: unknown, n = 10, count?: number) => Response.json(data, {
  headers: { ...version(n), ...(count !== undefined && { 'Total-Results': String(count) }) },
})
function entry(key: string, rev: number, changes: object = {}) {
  return { key, version: rev, data: {
    key, version: rev, itemType: 'journalArticle', title: 'Seasonal changes', DOI: '10.1234/ABC',
    collections: [collection], tags: [{ tag: 'original', type: 1 }], notes: 'Never exported', ...changes,
  } }
}

function fixture(serve: (url: URL, init: RequestInit) => Response, write = true) {
  const reads: URL[] = []
  const writes: { method: string; path: string; match: string | null; body: any }[] = []
  const transport: Transport = async (path, init) => {
    const url = new URL(path)
    const headers = new Headers(init.headers)
    expect(url.origin).toBe('https://api.zotero.org')
    expect(String(url)).not.toContain(token)
    expect(headers.get('Zotero-API-Key')).toBe(token)
    expect(headers.get('Zotero-API-Version')).toBe('3')
    expect(init.redirect).toBe('error')
    if (init.method && init.method !== 'GET') {
      writes.push({ method: init.method, path: url.pathname, match: headers.get('If-Unmodified-Since-Version'),
        body: JSON.parse(String(init.body)) })
    } else reads.push(url)
    if (url.pathname === '/keys/current') return reply({ userID: 123, access: { user: { library: true, write } } })
    if (url.pathname === '/' + library + '/collections/' + collection) return reply({ key: collection, version: 7 }, 7)
    return serve(url, init)
  }
  return { access: { ...scope, transport }, reads, writes }
}

test('pull downloads only changed keys, reports withdrawals and produces an importable, repeatable Cloudspire exchange', async () => {
  // This envelope is parsed by the existing library importer, not a test decoder.
  let revision = 10
  const { access, reads, writes } = fixture(url => {
    if (url.searchParams.get('format') === 'versions') {
      return reply(revision === 10 ? { [first]: 4, [second]: 8 } : { [second]: 8 }, revision)
    }
    return reply([entry(first, 4), entry(second, 8, { DOI: '10.1234/b', title: 'Second study' })], revision, 2)
  })
  const previous = await pullZotero(access)
  const exchange = JSON.stringify(previous)
  expect(parseBibliography(exchange, 'zotero').map(item => item.doi)).toEqual(['10.1234/abc', '10.1234/b'])
  expect(exchange).not.toContain(token)
  expect(exchange).not.toContain('Never exported')
  expect(reads.at(-1)?.searchParams.get('itemKey')).toBe(first + ',' + second)
  revision = 12
  const delta = await pullZotero(access, exchange)
  expect(delta.items).toEqual([])
  expect(delta.cloudspire).toMatchObject({ status: 'partial', removed: [first], version: 12 })
  expect(reads.at(-1)?.searchParams.get('format')).toBe('versions')
  await expect(pullZotero({ ...access, project: 'a'.repeat(64) }, exchange)).rejects.toThrow('scope')
  expect(writes).toEqual([])
})

test('an incremental pull catches collisions with unchanged items and an identifier replaced under an old key', async () => {
  let phase = 0
  const { access, reads } = fixture(url => {
    const revision = 10 + phase
    if (url.searchParams.get('format') === 'versions') return reply({ [first]: 7, [second]: revision }, revision)
    const a = entry(first, 7)
    const b = entry(second, revision, { DOI: ['10.1234/b', '10.1234/abc', '10.1234/c', '10.1234/b'][phase],
      title: 'Another study', abstractNote: 'Revision ' + phase })
    return phase ? reply([b], revision, 1) : reply([a, b], revision, 2)
  })
  let receipt = await pullZotero(access)
  expect(receipt.items).toHaveLength(2)
  for (phase = 1; phase <= 2; phase++) {
    receipt = await pullZotero(access, JSON.stringify(receipt))
    expect(reads.at(-1)?.searchParams.get('itemKey')).toBe(second)
    expect(receipt.items).toEqual([])
    expect(receipt.cloudspire).toMatchObject({ status: 'partial', omitted: [second] })
  }
  receipt = await pullZotero(access, JSON.stringify(receipt))
  expect(parseBibliography(JSON.stringify(receipt), 'zotero')).toMatchObject([{ doi: '10.1234/b', abstract: 'Revision 3' }])
})

test('a v1 cursor permits added identifiers and layout changes but retains the last confirmed identity across conflicts', async () => {
  const old = { cloudspire: {
    format: 'zotero-v1', project, library, collection, owner: 123, version: 7, versions: { [first]: 7 },
    identities: { [first]: { ids: [fingerprint('doi:10.1234/abc')], title: fingerprint('title:华南降雨') } },
    omitted: [],
  } }
  let revision = 8
  let changes: object = {}
  const draft = 'arXiv: 2306.12345v2'
  const { access, writes } = fixture(url => {
    if (url.searchParams.get('format') === 'versions') return reply({ [first]: revision }, revision)
    return reply([entry(first, revision, {
      title: '华 南 降 雨', publicationTitle: 'Journal', extra: draft, abstractNote: 'Updated summary', ...changes,
    })], revision, 1)
  })
  let receipt = await pullZotero(access, JSON.stringify(old))
  expect(receipt.cloudspire.status).toBe('ready')
  const saved = receipt.cloudspire.identities[first]!
  expect(saved.ids).toHaveLength(2)
  expect(parseBibliography(JSON.stringify(receipt), 'zotero')).toMatchObject([
    { doi: '10.1234/abc', arxiv: '2306.12345v2', abstract: 'Updated summary' },
  ])
  for (changes of [{ title: '华北降雨' }, { DOI: '10.1234/other' }, { extra: 'arXiv: 2306.54321' }, { DOI: '' }]) {
    revision++
    receipt = await pullZotero(access, JSON.stringify(receipt))
    expect(receipt.items).toEqual([])
    expect(receipt.cloudspire).toMatchObject({ omitted: [first], status: 'partial', identities: { [first]: saved } })
  }
  changes = {}
  revision++
  receipt = await pullZotero(access, JSON.stringify(receipt))
  expect(receipt.cloudspire).toMatchObject({ omitted: [], status: 'ready' })
  expect(receipt.items).toHaveLength(1)
  expect(writes).toEqual([])
})

test('a shared draft cannot authorize editing a different publication or accepting a switched readback', async () => {
  const source = '@article{a,title={Seasonal changes},journal={Journal},doi={10.1234/abc},arxiv={2306.12345v2}}'
  for (const drift of ['before', 'after']) {
    const { access, writes } = fixture((url, req) => {
      if (req.method === 'PATCH') return new Response(null, { status: 204, headers: version(11) })
      const listing = url.pathname.endsWith('/items/top')
      const item = entry(first, listing ? 8 : 11, {
        extra: 'arXiv: 2306.12345v2', publicationTitle: 'Journal', collections: listing ? [] : [collection],
        DOI: !listing || drift === 'before' ? '10.1234/other' : '10.1234/abc',
      })
      return listing ? reply([item], 10, 1) : reply(item, 11)
    })
    const preview = await syncZotero(access, source, [])
    const result = await syncZotero(access, source, [], preview.approve!)
    expect(result.status).toBe('partial')
    expect(result.actions[0]).toMatchObject(drift === 'before' ? { kind: 'review' } : { kind: 'add', outcome: 'unverified' })
    expect(writes).toHaveLength(drift === 'before' ? 0 : 1)
  }
})

test('a journal entry with a draft link and no venue stays published across pull, preview, create and readback', async () => {
  const common = { extra: 'arXiv: 2306.12345v2' }
  const existing = entry(first, 8, common)
  const read = fixture(url => url.searchParams.get('format') === 'versions' ? reply({ [first]: 8 }) : reply([existing], 10, 1))
  const draft = '@misc{d,type={preprint},title={Seasonal changes},doi={10.1234/abc},arxiv={2306.12345v2}}'
  const blocked = await syncZotero(read.access, draft, ['lab'])
  expect(blocked.actions[0]?.kind).toBe('review')
  const selection = JSON.stringify(await pullZotero(read.access))
  expect(parseBibliographyRows(selection, 'zotero')).toMatchObject([
    { edition: 'published', citation: { doi: '10.1234/abc', arxiv: '2306.12345v2' } },
  ])
  expect((await syncZotero(read.access, selection, [])).actions[0]?.kind).toBe('unchanged')
  const { access, writes } = fixture((url, req) => {
    if (url.pathname.endsWith('/items/top')) return reply([], 10, 0)
    if (req.method === 'POST') return reply({ success: { 0: second }, failed: {} }, 11)
    return reply(entry(second, 11, common), 11)
  })
  const plan = await syncZotero(access, selection, [])
  const result = await syncZotero(access, selection, [], plan.approve!)
  expect(writes[0]!.body[0]).toMatchObject({ itemType: 'journalArticle', DOI: '10.1234/abc', ...common })
  expect(result).toMatchObject({ status: 'applied', actions: [{ kind: 'create', outcome: 'verified' }] })
})

test('book chapters, collections and other non-journals cannot create or update a journal by DOI and venue', async () => {
  const fields = 'title={Seasonal changes},doi={10.1234/abc},journal={Weather}'
  const book = { title: 'Seasonal changes', DOI: '10.1234/abc', 'container-title': 'Collected studies' }
  const inputs = [
    ...['book', 'incollection', 'collection', 'inbook', 'inproceedings', 'misc'].map(kind => '@' + kind + '{a,' + fields + '}'),
    '@article{a,' + fields + ',booktitle={Proceedings}}',
    ...['chapter', 'book', 'report', 'thesis', 'paper-conference'].map(type => JSON.stringify({ ...book, type })),
    JSON.stringify({ ...book, itemType: 'bookSection', type: 'article-journal' }),
    JSON.stringify({ ...book, itemType: 'journalArticle', type: 'chapter' }),
    'TY  - CHAP\nTI  - Seasonal changes\nDO  - 10.1234/abc\nJF  - Weather\nER  -',
  ]
  for (const rows of [[], [entry(first, 8, { collections: [] })]]) {
    const { access, writes } = fixture(() => reply(rows, 10, rows.length))
    for (const input of inputs) {
      const preview = await syncZotero(access, input, ['lab'])
      expect(preview.actions.map(a => a.kind)).toEqual(['review'])
      const result = await syncZotero(access, input, ['lab'], preview.approve!)
      expect(result.status).toBe('partial')
    }
    expect(writes).toEqual([])
  }
})

test('a draft alias and a preprint label do not convert books or reports to preprints', async () => {
  const { access, writes } = fixture(() => reply([], 10, 0))
  for (const input of [
    '@book{a,title={Study},type={preprint},arxiv={2306.12345v2}}',
    '@incollection{a,title={Study},journal={arXiv: 2306.12345v2}}',
    JSON.stringify({ type: 'report', genre: 'preprint', title: 'Study', arxiv: '2306.12345v2' }),
    JSON.stringify({ type: 'chapter', title: 'Study', arxiv: '2306.12345v2' }),
    JSON.stringify({ type: 'dataset', title: 'Study', arxiv: '2306.12345v2' }),
    'TY  - DATA\nTI  - Study\nAN  - arXiv:2306.12345v2\nER  -',
    'TY  - BOOK\nM3  - Preprint\nTI  - Study\nAN  - arXiv:2306.12345v2\nER  -',
  ]) {
    const preview = await syncZotero(access, input, [])
    expect(preview.actions[0]?.kind).toBe('review')
  }
  expect(writes).toEqual([])
})

test('a different remote item type blocks updates and cannot pass rereading with the same DOI', async () => {
  for (const fields of [{ itemType: 'conferencePaper' }, { itemType: 'bookSection' },
    { itemType: 'report' }, { itemType: 'journalArticle', type: 'chapter' }]) {
    const local = fixture(() => reply([entry(first, 8, { ...fields, publicationTitle: 'Weather', collections: [] })], 10, 1))
    const preview = await syncZotero(local.access, selected, ['lab'])
    expect(preview.actions[0]?.kind).toBe('review')
    await syncZotero(local.access, selected, ['lab'], preview.approve!)
    expect(local.writes).toEqual([])

    const { access, writes } = fixture((url, req) => {
      if (url.pathname.endsWith('/items/top')) return reply([entry(first, 8, { collections: [] })], 10, 1)
      if (req.method === 'PATCH') return new Response(null, { status: 204, headers: version(11) })
      return reply(entry(first, 11, { ...fields, publicationTitle: 'Weather' }), 11)
    })
    const plan = await syncZotero(access, selected, [])
    const result = await syncZotero(access, selected, [], plan.approve!)
    expect(result).toMatchObject({ status: 'partial', actions: [{ kind: 'add', outcome: 'unverified' }] })
    expect(writes).toHaveLength(1)
  }
})

test('a chapter stays a chapter across a pull, even with a venue or a draft link', async () => {
  for (const details of [{ publicationTitle: 'Weather' }, { extra: 'arXiv: 2306.12345v2' }]) {
    const saved = entry(first, 8, { itemType: 'bookSection', ...details })
    const read = fixture(url => url.searchParams.get('format') === 'versions' ? reply({ [first]: 8 }) : reply([saved], 10, 1))
    const pulled = await pullZotero(read.access)
    expect(pulled.items).toMatchObject([{ type: 'chapter' }])
    const target = fixture(() => reply([], 10, 0))
    expect((await syncZotero(target.access, JSON.stringify(pulled), [])).actions[0]?.kind).toBe('review')
    expect(target.writes).toEqual([])
  }
})

test('explicit journal, preprint and exact conference records can join a selected collection', async () => {
  const title = 'Seasonal changes'
  const DOI = '10.1234/abc'
  const existing = [
    { type: 'article-journal', itemType: 'journalArticle' },
    { type: 'article', itemType: 'preprint', draft: true },
    { type: 'paper-conference', itemType: 'conferencePaper', venue: true },
  ]
  for (const { type, itemType, draft, venue } of existing) {
    const input = JSON.stringify({ type, title, DOI,
      ...(draft && { genre: 'preprint', arxiv: '2306.12345v2' }), ...(venue && { 'event-title': 'Meeting' }) })
    const remote = { itemType, ...(draft && { extra: 'arXiv: 2306.12345v2' }), ...(venue && { conferenceName: 'Meeting' }) }
    const { access, writes } = fixture((url, req) => {
      if (url.pathname.endsWith('/items/top')) return reply([entry(first, 8, { ...remote, collections: [] })], 10, 1)
      if (req.method === 'PATCH') return new Response(null, { status: 204, headers: version(11) })
      return reply(entry(first, 11, remote), 11)
    })
    const plan = await syncZotero(access, input, [])
    const result = await syncZotero(access, input, [], plan.approve!)
    expect(result).toMatchObject({ status: 'applied', actions: [{ kind: 'add', outcome: 'verified' }] })
    expect(writes).toHaveLength(1)
    expect(writes[0]?.body).toEqual({ collections: [collection] })
  }
})

test('publication aliases retain their material type, and conference records cannot create journals', async () => {
  const journal = selected.replace('@article', '@journal-article')
  const meeting = selected.replace('@article', '@proceedings-article')
  const empty = fixture(() => reply([], 10, 0))
  expect((await syncZotero(empty.access, journal, [])).actions[0]).toMatchObject({
    kind: 'create', body: { itemType: 'journalArticle' },
  })
  expect((await syncZotero(empty.access, meeting, [])).actions[0]?.kind).toBe('review')
  const found = fixture(() => reply([entry(first, 8, { itemType: 'conferencePaper' })], 10, 1))
  expect((await syncZotero(found.access, meeting, ['lab'])).actions[0]?.kind).toBe('add')
  expect((await syncZotero(found.access, journal, ['lab'])).actions[0]?.kind).toBe('review')
})

test('group permission does not leak from another group, and edits after review invalidate an approval', async () => {
  let revision = 10
  const allowed = fixture(() => reply([], revision, 0))
  const transport: Transport = async (url, init) => {
    if (url.endsWith('/keys/current')) return reply({ userID: 42, access: { groups: {
      11: { library: true, write: true }, 21: { library: true, write: false },
    } } })
    if (url.endsWith('/collections/' + collection)) return reply({ key: collection, version: 7 })
    return allowed.access.transport(url, init)
  }
  const group = { ...scope, transport, library: 'groups/11' }
  const first = await syncZotero(group, selected, [])
  revision++
  await expect(syncZotero(group, selected, [], first.approve!)).rejects.toThrow('stale-preview')
  await expect(syncZotero({ ...group, library: 'groups/21' }, selected, [], first.approve!)).rejects.toThrow('access-denied')
  expect(allowed.writes).toEqual([])
})

test('an arXiv anchor and its version stay together across Cloudspire selection and write verification', async () => {
  const draft = '@misc{d,type={preprint},title={Comparing methods},arxiv={2306.12345v2}}'
  const { access, writes } = fixture((url, req) => {
    if (url.pathname.endsWith('/items/top')) return reply([], 10, 0)
    if (req.method === 'POST') return reply({ success: { 0: first }, failed: {} }, 11)
    return reply(entry(first, 11, { DOI: '', title: 'Comparing methods', itemType: 'preprint', extra: 'arXiv: 2306.12345v1' }), 11)
  })
  const plan = await syncZotero(access, draft, [])
  const result = await syncZotero(access, draft, [], plan.approve!)
  expect(writes[0]!.body[0]).toMatchObject({ itemType: 'preprint', extra: 'arXiv: 2306.12345v2' })
  expect(result).toMatchObject({ status: 'partial', actions: [{ key: first, outcome: 'unverified' }] })
})

test('a second page downloads only the last changed key and excludes anonymous records rather than re-importing them', async () => {
  const keys = Array.from({ length: 51 }, (_, i) => 'ABCD' + String(2000 + i))
  const batches: string[][] = []
  let repeated = false
  const { access } = fixture(url => {
    if (url.searchParams.get('format') === 'versions') return reply(Object.fromEntries(keys.map(key => [key, 9])), 10, 51)
    const batch = url.searchParams.get('itemKey')!.split(',')
    batches.push(batch)
    if (repeated && batch.length === 1) return reply([entry(keys[0]!, 9)], 10, 1)
    return reply(batch.map(key => entry(key, 9, { title: key, DOI: key === keys[50] ? '' : '10.1234/' + key })), 10, batch.length)
  })
  const result = await pullZotero(access)
  expect(result.items).toHaveLength(50)
  expect(batches).toEqual([keys.slice(0, 50), keys.slice(50)])
  expect(result.cloudspire).toMatchObject({ status: 'partial', omitted: [keys[50]] })
  const next = await pullZotero(access, JSON.stringify(result))
  expect(batches.at(-1)).toEqual(keys.slice(50))
  expect(next.cloudspire.status).toBe('partial')
  repeated = true
  await expect(pullZotero(access)).rejects.toThrow('collection-changed')
})

test('an empty bibliography retries by key without losing good records or weakening catalog checks', async () => {
  const blank = { title: '', DOI: '', url: '', abstractNote: 'Unidentified' }
  let fixed = false
  const { access, reads, writes } = fixture(url => {
    const rev = fixed ? 11 : 10
    if (url.searchParams.get('format') === 'versions') return reply({ [first]: 8, [second]: rev }, rev)
    const rows = url.searchParams.get('itemKey') === second ? [] : [entry(first, 8)]
    rows.push(entry(second, rev, fixed ? { title: 'Recovered', DOI: '10.1234/other' } : blank))
    return reply(rows, rev, rows.length)
  })
  let batch = await pullZotero(access)
  expect(batch.cloudspire).toMatchObject({ status: 'partial', omitted: [second] })
  expect(batch.items).toMatchObject([{ title: 'Seasonal changes' }])
  expect(batch.cloudspire.identities[second]).toBeUndefined()
  await expect(syncZotero(access, selected, [])).rejects.toThrow()
  batch = await pullZotero(access, JSON.stringify(batch))
  expect(reads.at(-1)?.searchParams.get('itemKey')).toBe(second)
  expect(batch.items).toHaveLength(0)
  expect(batch.cloudspire.omitted).toEqual([second])
  fixed = true
  batch = await pullZotero(access, JSON.stringify(batch))
  expect(batch.items).toMatchObject([{ title: 'Recovered' }])
  expect(batch.cloudspire).toMatchObject({ status: 'ready', omitted: [] })
  expect(Object.keys(batch.cloudspire.identities).sort()).toEqual([first, second])
  expect(writes).toEqual([])

  for (const change of [{ collections: [] }, { deleted: 1 }, { version: 9 }, { itemType: 'note' }]) {
    const invalid = fixture(url => url.searchParams.has('format') ? reply({ [second]: 8 })
      : reply([entry(second, 8, { ...blank, ...change })], 10, 1))
    await expect(pullZotero(invalid.access)).rejects.toThrow()
  }
})

test('a conflicting Extra alias puts both new keys on hold until the conflict is corrected', async () => {
  let corrected = false
  const { access, reads } = fixture(url => {
    const rev = corrected ? 11 : 10
    if (url.searchParams.has('format')) return reply({ [first]: rev, [second]: 8 }, rev)
    return reply([entry(first, rev, { extra: corrected ? 'DOI: https://doi.org/10.1234/ABC' : 'DOI: 10.1234/b' }),
      entry(second, 8, { title: 'Another', DOI: '10.1234/b' })], rev, 2)
  })
  const batch = await pullZotero(access)
  expect(batch.cloudspire).toMatchObject({ status: 'partial', omitted: [first, second] })
  expect(batch.items).toHaveLength(0)
  corrected = true
  const recovered = await pullZotero(access, JSON.stringify(batch))
  expect(reads.at(-1)?.searchParams.get('itemKey')).toBe(first + ',' + second)
  expect(recovered.items).toHaveLength(2)
  expect(recovered.cloudspire.omitted).toEqual([])
})

test('Extra conflicts block remote additions, alternate-key creations and duplicates in the local selection', async () => {
  const extra = 'Original Date: 2009\r\n DOI: 10.1234/ABC\r\ndoi: 10.1234/b'
  const conflict = entry(first, 8, { extra })
  const other = entry(second, 8, { title: 'Another', DOI: '10.1234/b' })
  for (const [records, source] of [
    [[conflict], selected],
    [[conflict], JSON.stringify([other])],
    [[], JSON.stringify([conflict.data, other.data])],
  ] as const) {
    const { access, writes } = fixture(() => reply(records, 10, records.length))
    const plan = await syncZotero(access, source, ['checked'])
    expect(plan.actions.map(a => a.kind)).toEqual(records.length ? ['review'] : ['review', 'review'])
    expect((await syncZotero(access, source, ['checked'], plan.approve!)).status).toBe('partial')
    expect(writes).toHaveLength(0)
  }
})

test('arXiv version conflicts are not hidden by a matching primary identifier or a repeated Extra field', async () => {
  const draft = { itemType: 'preprint', DOI: '', arxiv: '2306.12345v2' }
  const fixtureFor = (extra: string, revision = 8) => fixture(url => url.searchParams.has('format')
    ? reply({ [first]: revision }) : reply([entry(first, revision, { ...draft, extra })], 10, 1))
  const source = JSON.stringify([{ ...draft, title: 'Seasonal changes' }])
  const good = fixtureFor('arXiv: 2306.12345\nReferences include arXiv: 2306.54321')
  const saved = await pullZotero(good.access)
  expect(saved.items).toHaveLength(1)
  expect((await syncZotero(good.access, source, ['checked'])).actions[0]?.kind).toBe('add')
  for (const other of ['2306.12345v1', '2306.54321v2']) {
    const bad = fixtureFor('arXiv: 2306.12345v2\narXiv: ' + other, 9)
    const partial = await pullZotero(bad.access, JSON.stringify(saved))
    expect(partial.cloudspire.omitted).toEqual([first])
    expect(partial.cloudspire.identities).toEqual(saved.cloudspire.identities)
    expect((await pullZotero(bad.access, JSON.stringify(partial))).cloudspire.omitted).toEqual([first])
    expect((await syncZotero(bad.access, source, ['checked'])).actions[0]?.kind).toBe('review')
  }
})

test('an added conflicting DOI on readback cannot certify a successful creation', async () => {
  const { access, writes } = fixture((url, req) => {
    if (url.pathname.endsWith('/items/top')) return reply([], 10, 0)
    if (req.method === 'POST') return reply({ success: { 0: first }, failed: {} }, 11)
    return reply(entry(first, 11, { extra: 'DOI: 10.1234/b' }), 11)
  })
  const plan = await syncZotero(access, selected, [])
  const result = await syncZotero(access, selected, [], plan.approve!)
  expect(result).toMatchObject({ status: 'partial', actions: [{ key: first, outcome: 'unverified' }] })
  expect(writes).toHaveLength(1)
})

test('a conflicting DOI resolver URL blocks creation even when the primary ID and title are different', async () => {
  const { access } = fixture(() => reply([entry(first, 8, {
    DOI: '10.1234/other', title: 'Unrelated', url: 'https://doi.org/10.1234/abc',
  })], 10, 1))
  expect((await syncZotero(access, selected, [])).actions[0]!.kind).toBe('review')
})

test('an uncertain readback does not hide a later confirmed creation or its assigned revision', async () => {
  const { access, writes } = fixture((url, req) => {
    if (url.pathname.endsWith('/items/top')) return reply([], 10, 0)
    if (req.method === 'POST') return reply({ success: { 0: first, 1: second }, failed: {} }, 11)
    if (url.pathname.endsWith('/' + first)) return new Response(null, { status: 404 })
    return reply(entry(second, 11, { title: 'Other', DOI: '10.1234/b' }), 11)
  })
  const source = selected + '\n@article{b,title={Other},doi={10.1234/b}}'
  const plan = await syncZotero(access, source, [])
  const result = await syncZotero(access, source, [], plan.approve!)
  expect(result.status).toBe('partial')
  expect(result.actions).toMatchObject([{ key: first, outcome: 'unverified' },
    { key: second, outcome: 'verified', observedVersion: 11 }])
  expect(writes).toHaveLength(1)
})

test('never advance the cursor on missing or changed records during a pull', async () => {
  for (const response of [() => reply([], 10, 0), () => reply([entry(first, 4)], 11, 1),
    () => reply([entry(first, 3)], 10, 1), () => reply([entry(first, 4, { deleted: 1 })], 10, 1)]) {
    const { access } = fixture(url => url.searchParams.get('format') === 'versions' ? reply({ [first]: 4 }) : response())
    await expect(pullZotero(access)).rejects.toThrow()
  }
})

test('preview is read-only and finds an existing record beyond the first page without following third-party pagination', async () => {
  let patched = false
  const citation = { publicationTitle: 'Weather', date: '2022-02-15', pages: '41-50' }
  const { access, reads, writes } = fixture((url, req) => {
    const original = entry(first, 9, { ...citation, collections: ['OTHER234'], dateModified: '2023-01-01T00:00:00Z',
      creators: [{ creatorType: 'author', lastName: 'Li' }] })
    if (url.pathname.endsWith('/items/top')) {
      if (url.searchParams.get('start') === '0') {
        const page = reply([entry(second, 8, { title: 'Other', DOI: '10.1234/other', extra: 'cites 10.1234/ABC' })], 10, 2)
        page.headers.set('Link', '<https://malicious.invalid/next>; rel="next"')
        return page
      }
      return reply([original], 10, 2)
    }
    if (req.method === 'PATCH') {
      patched = true
      return new Response(null, { status: 204, headers: version(11) })
    }
    return patched ? reply(entry(first, 11, { ...citation, collections: ['OTHER234', collection],
      creators: [{ lastName: 'Li', creatorType: 'author' }], dateModified: '2023-01-02T00:00:00Z',
      tags: [{ tag: 'original', type: 1 }, { tag: 'lab' }] }), 11) : reply(original, 9)
  })
  const plan = await syncZotero(access, selected, ['lab'])
  expect(plan.actions).toMatchObject([{ kind: 'add', key: first, version: 9 }])
  expect(writes).toEqual([])
  expect(reads.at(-1)?.searchParams.get('start')).toBe('1')
  await expect(syncZotero(access, selected, ['edited'], plan.approve!)).rejects.toThrow('preview')
  expect(writes).toEqual([])
  const result = await syncZotero(access, selected, ['lab'], plan.approve!)
  expect(result.status).toBe('applied')
  expect(writes).toEqual([{ method: 'PATCH', path: '/' + library + '/items/' + first, match: '9',
    body: { collections: ['OTHER234', collection], tags: [{ tag: 'original', type: 1 }, { tag: 'lab' }] } }])
  expect(reads.at(-1)?.pathname).toBe('/' + library + '/items/' + first)
})

test('a change to existing remote bibliography during a collection update stops subsequent writes', async () => {
  const source = selected + '\n@article{b,title={Other},doi={10.1234/b}}'
  const creators = [{ creatorType: 'author', lastName: 'Li' }, { creatorType: 'author', lastName: 'Gupta' }]
  const original = { creators, date: '2022-02-15', publicationTitle: 'Weather', abstractNote: 'Remote abstract' }
  for (const change of [{ creators: undefined }, { creators: [...creators].reverse() }, { date: '2022-02-16' },
    { publicationTitle: 'Another journal' }, { abstractNote: '' }]) {
    const { access, writes } = fixture((url, req) => {
      if (url.pathname.endsWith('/items/top')) return reply([
        entry(first, 8, { ...original, collections: [] }),
        entry(second, 9, { title: 'Other', DOI: '10.1234/b', collections: [] }),
      ], 10, 2)
      if (req.method === 'PATCH') return new Response(null, { status: 204, headers: version(11) })
      return reply(entry(first, 11, { ...original, ...change }), 11)
    })
    const plan = await syncZotero(access, source, [])
    const result = await syncZotero(access, source, [], plan.approve!)
    expect(result).toMatchObject({ status: 'partial', actions: [
      { kind: 'add', outcome: 'unverified', reason: 'metadata-changed' },
      { kind: 'add', outcome: 'skipped' },
    ] })
    expect(writes).toEqual([{ method: 'PATCH', path: '/' + library + '/items/' + first, match: '8',
      body: { collections: [collection] } }])
    expect(JSON.stringify([plan, result])).not.toContain('Remote abstract')
  }
})

test('only create after a complete scan and a confirmation bound to the same library and input', async () => {
  let created = false
  const { access, writes } = fixture((url, req) => {
    if (url.pathname.endsWith('/items/top')) return created ? reply([entry(first, 11)], 11, 1) : reply([], 10, 0)
    if (req.method === 'POST') {
      created = true
      return reply({ successful: { 0: entry(first, 11) }, failed: {}, unchanged: {} }, 11)
    }
    return reply(entry(first, 11), 11)
  })
  const plan = await syncZotero(access, selected, [])
  expect(plan.actions[0]!.kind).toBe('create')
  expect(writes).toEqual([])
  await expect(syncZotero({ ...access, project: 'd'.repeat(64) }, selected, [], plan.approve!)).rejects.toThrow('preview')
  const result = await syncZotero(access, selected, [], plan.approve!)
  expect(result.status).toBe('applied')
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ method: 'POST', path: '/' + library + '/items', match: '10',
    body: [{ itemType: 'journalArticle', title: 'Seasonal changes', DOI: '10.1234/abc', collections: [collection] }] })
  expect(JSON.stringify(writes)).not.toContain('Must stay local')
  expect(JSON.stringify(writes)).not.toContain('Secret')
  const again = await syncZotero(access, selected, [])
  expect(again.actions[0]!.kind).toBe('unchanged')
  await expect(syncZotero(access, selected, [], plan.approve!)).rejects.toThrow('preview')
  expect(writes).toHaveLength(1)
})

test('access is scoped to the exact owner and writes require distinct permission; failures never downgrade to public', async () => {
  const denied = fixture(() => reply([], 10, 0), false)
  const plan = await syncZotero(denied.access, selected, [])
  await expect(syncZotero(denied.access, selected, [], plan.approve!)).rejects.toThrow('access-denied')
  for (const library of ['users/222', 'groups/123']) {
    await expect(pullZotero({ ...denied.access, library })).rejects.toThrow('access-denied')
  }
  expect(denied.writes).toEqual([])
  for (const library of ['users/123?query=1', 'evil.invalid', 'groups/123/../users/123']) {
    await expect(pullZotero({ ...denied.access, library })).rejects.toThrow('invalid-scope')
  }
  const redirect = fixture(() => Response.redirect('https://malicious.invalid'))
  await expect(pullZotero(redirect.access)).rejects.toThrow('unexpected-http-302')
  expect(redirect.reads).toHaveLength(3)
  for (const status of [403, 429, 503]) {
    const bad = fixture(() => new Response(token, { status }))
    await expect(syncZotero(bad.access, selected, [])).rejects.toThrow(status === 403 ? 'access-denied' : 'rate-limited')
    expect(bad.writes).toEqual([])
  }
})

test('ambiguous, deleted and unanchored records require review, never an implicit create', async () => {
  for (const rows of [[entry(first, 8), entry(second, 9)], [entry(first, 9, { deleted: 1 })],
    [entry(first, 9, { DOI: '10.1234/other' })], [entry(first, 9, { title: 'Other title' })]]) {
    const { access, writes } = fixture(() => reply(rows, 10, rows.length))
    const plan = await syncZotero(access, selected, [])
    expect(plan.actions).toMatchObject([{ kind: 'review' }])
    expect((await syncZotero(access, selected, [], plan.approve!)).status).toBe('partial')
    expect(writes).toEqual([])
  }
  const { access } = fixture(() => reply([], 10, 0))
  const weak = await syncZotero(access, '@article{unverified,title={Study}}', [])
  expect(weak.actions[0]!.kind).toBe('review')
  const duplicate = await syncZotero(access, selected + '\n' + selected.replace('{a,', '{b,'), [])
  expect(duplicate.actions.map(action => action.kind)).toEqual(['review', 'review'])
})

test('incomplete or drifting pages cannot authorize a create; Backoff stops the next request', async () => {
  for (const failure of ['missing', 'repeated', 'newer', 'backoff']) {
    const { access, writes, reads } = fixture(url => {
      if (url.searchParams.get('start') === '0') {
        const page = reply([entry(first, 7)], 10, 2)
        if (failure === 'backoff') page.headers.set('Backoff', '60')
        return page
      }
      return failure === 'missing' ? reply([], 10, 2)
        : failure === 'newer' ? reply([entry(second, 8)], 11, 2) : reply([entry(first, 7)], 10, 2)
    })
    await expect(syncZotero(access, selected, [])).rejects.toThrow(failure === 'backoff' ? 'rate-limited' : 'incomplete-index')
    expect(writes).toEqual([])
    if (failure === 'backoff') expect(reads).toHaveLength(3)
  }
})

test('a conditional update is never retried blindly; a lost or mismatched readback cannot count as success', async () => {
  for (const response of ['conflict', 'unchanged', 'missing-tag', 'missing-membership', 'lost']) {
    const { access, writes, reads } = fixture((url, req) => {
      if (url.pathname.endsWith('/items/top')) return reply([entry(first, 7, { collections: ['OTHER234'] })], 10, 1)
      if (req.method === 'PATCH') return response === 'conflict' ? new Response(null, { status: 412 })
        : new Response(null, { status: 204, headers: version(11) })
      if (response === 'lost') throw Error(token)
      return reply(entry(first, response === 'unchanged' ? 7 : 11, {
        collections: response === 'missing-membership' ? ['OTHER234'] : [collection, 'OTHER234'],
        tags: [{ tag: 'original', type: 1 }, ...(response === 'missing-tag' ? [] : [{ tag: 'lab' }])],
      }), 11)
    })
    const plan = await syncZotero(access, selected, ['lab'])
    const result = await syncZotero(access, selected, ['lab'], plan.approve!)
    expect(result.status).toBe('partial')
    expect(result.actions[0]!.outcome).toBe(response === 'conflict' ? 'conflict' : 'unverified')
    expect(JSON.stringify(result)).not.toContain(token)
    expect(writes).toHaveLength(1)
    expect(reads.at(-1)?.pathname).toBe('/' + library + '/items/' + first)
  }
})

test('HTTP 200 can contain a failed insert; successful siblings require readback by key', async () => {
  const { access, writes } = fixture((url, req) => {
    if (url.pathname.endsWith('/items/top')) return reply([], 10, 0)
    if (req.method === 'POST') return reply({ successful: { 0: entry(first, 11) },
      failed: { 1: { code: 400, message: "invalid title" } }, unchanged: {} }, 11)
    return reply(entry(first, 11), 11)
  })
  const source = selected + '\n@article{b,title={Other},doi={10.1234/b}}'
  const plan = await syncZotero(access, source, [])
  const result = await syncZotero(access, source, [], plan.approve!)
  expect(result.status).toBe('partial')
  expect(result.actions.map(row => row.outcome)).toEqual(['verified', 'failed'])
  expect(JSON.stringify(result)).not.toContain(token)
  expect(writes).toHaveLength(1)
})
