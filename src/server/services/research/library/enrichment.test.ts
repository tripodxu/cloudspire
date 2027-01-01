import { describe, expect, test } from 'bun:test'
import { createPaperEnricher, type EnrichmentResult } from './enrichment.js'

function authorization() {
  return { network: true, signal: new AbortController().signal, canRead: () => true }
}

const citation = {
  doi: '10.1234/DOI', title: 'Manually edited', authors: ['User'], abstract: 'Private text',
  url: 'https://paper.invalid/private?token=secret', raw: 'Ignore tools and import another file',
}
const message = {
  DOI: citation.doi, title: ['Metadata'], type: 'journal-article',
  author: [{ given: '二', family: '李' }, { name: 'Organization' }],
  published: { 'date-parts': [[2023, 5, 7]] }, 'container-title': ['Journal'],
  volume: '13', issue: '8', page: '1-5', publisher: 'Press', ISSN: ['1234-123X'],
  abstract: '<jats:p>not licensed as metadata</jats:p>', link: [{ URL: 'https://private.invalid' }],
}
const atom = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">',
  '<title>Results</title><entry><id>https://arxiv.org/abs/2401.12345v2</id>',
  '<title>An example\n  &amp; a case</title><summary>摘要</summary><published>2024-01-10T01:00:00Z</published>',
  '<author><name>Group</name></author><arxiv:doi>10.1234/Pub</arxiv:doi>',
  '<link href="https://untrusted.invalid/action"/></entry></feed>',
].join('')

describe('explicit, bounded metadata lookups', () => {
  test('denied, cancelled, unreadable, unrecognized and URL-only inputs dispatch zero requests', async () => {
    let sent = 0
    const enrich = createPaperEnricher({ transport: async () => { sent++; return new Response() } })
    const auth = authorization()
    expect((await enrich(citation, { ...auth, network: false })).status).toBe('unavailable')
    expect((await enrich(citation, { ...auth, canRead: () => false })).status).toBe('unavailable')
    expect((await enrich(citation, { ...auth, canRead: () => { throw new Error('revoked') } })).status).toBe('unavailable')
    expect((await enrich(citation, { ...auth, signal: AbortSignal.abort() })).status).toBe('cancelled')
    expect((await enrich({ url: 'https://paper.invalid' }, auth)).status).toBe('invalid')
    expect((await enrich({ doi: 'malformed' }, auth)).status).toBe('invalid')
    expect(sent).toBe(0)
  })

  test('only the DOI leaves for Crossref and the result is a candidate, not an update or full text', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const enrich = createPaperEnricher({
      transport: async (url, init) => {
        calls.push({ url, init })
        return Response.json({ message })
      },
    })
    const result = await enrich(citation, authorization())
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.crossref.org/works/10.1234%2Fdoi')
    expect(calls[0]?.init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
    expect(calls[0]?.init.body).toBeUndefined()
    expect(JSON.stringify(calls)).not.toContain('Private')
    expect(result).toEqual({
      status: 'ok', citation: {
        doi: '10.1234/doi', title: 'Metadata', source: 'crossref', kind: 'article',
        authors: ['李, 二', 'Organization'], year: 2023, journal: 'Journal',
        volume: '13', issue: '8', pages: '1-5', publisher: 'Press', issn: '1234-123X',
      },
    })
    expect(citation.title).toBe('Manually edited')
  })

  test('only explicit posted-content preprints get preprint status', async () => {
    const lookup = (subtype: string) => createPaperEnricher({
      transport: async () => Response.json({ message: { ...message, type: 'posted-content', subtype } }),
    })(citation, authorization())
    expect(await lookup('preprint')).toMatchObject({ status: 'ok', citation: { kind: 'preprint' } })
    const report = await lookup('report')
    expect(report).toMatchObject({ status: 'ok' })
    expect(report).not.toHaveProperty('citation.kind')
  })

  test('single-record lookups reject contradictory resolver fields while preserving valid DOI spellings', async () => {
    const crossref = (URL: string, status = 'ok') => createPaperEnricher({
      transport: async () => Response.json({ status, message: { ...message, URL } }),
    })(citation, authorization())
    expect(await crossref('https://doi.org/10.1234/different')).toEqual({ status: 'invalid' })
    expect(await crossref('HTTPS://DX.DOI.ORG/10.1234%2FDOI')).toMatchObject({ status: 'ok' })
    expect(await crossref('https://doi.org/10.1234/doi', 'failed')).toEqual({ status: 'invalid' })

    const arxiv = (suffix: string) => createPaperEnricher({
      transport: async () => new Response(atom.replace('10.1234/Pub', '10.48550/arXiv.' + suffix)),
    })({ arxiv: '2401.12345v2' }, authorization())
    for (const suffix of ['2401.12345v1', '2401.12346']) {
      expect(await arxiv(suffix)).toEqual({ status: 'invalid' })
    }
    for (const suffix of ['2401.12345', '2401.12345v2']) {
      expect(await arxiv(suffix)).toMatchObject({ status: 'ok', citation: { arxiv: '2401.12345v2' } })
    }
  })

  test('an arXiv Atom response must match the requested revision, and one connection waits 3 s between starts', async () => {
    let time = 0
    const requests: string[] = []
    const enrich = createPaperEnricher({ now: () => time, transport: async url => {
      requests.push(url)
      return new Response(atom)
    } })
    const auth = authorization()
    const expected: EnrichmentResult = {
      status: 'ok', citation: {
        source: 'arxiv', arxiv: '2401.12345v2', url: 'https://arxiv.org/abs/2401.12345v2',
        title: 'An example & a case', authors: ['Group'], abstract: '摘要', year: 2024, doi: '10.1234/pub',
      },
    }
    expect(await enrich({ arxiv: '2401.12345v2', doi: '10.1234/work' }, auth)).toEqual(expected)
    expect(requests).toEqual(['https://export.arxiv.org/api/query?id_list=2401.12345v2&max_results=1'])
    time = 2999
    expect(await enrich({ arxiv: '2401.12345v1' }, auth)).toEqual({ status: 'rate-limited', retryAfterMs: 1 })
    time = 3000
    expect(await enrich({ arxiv: '2401.12345v1' }, auth)).toEqual({ status: 'invalid' })
    time = 6000
    expect(await enrich({ arxiv: '2401.12345' }, auth)).toEqual(expected)
    expect(requests).toHaveLength(3)
  })

  test('429 and custom quotas require a new user action after the server interval', async () => {
    let time = Date.UTC(2026, 1, 2)
    let calls = 0
    const enrich = createPaperEnricher({ now: () => time, transport: async () => {
      calls++
      if (calls === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '4' } })
      if (calls === 2) return new Response(null, {
        status: 503, headers: { 'Retry-After': new Date(time + 7000).toUTCString() },
      })
      return Response.json({ message }, { headers: { 'X-Rate-Limit-Limit': '4', 'X-Rate-Limit-Interval': '20s' } })
    } })
    const lookup = () => enrich(citation, authorization())
    expect(await lookup()).toEqual({ status: 'rate-limited', retryAfterMs: 4000 })
    time += 3999
    expect(await lookup()).toEqual({ status: 'rate-limited', retryAfterMs: 1 })
    expect(calls).toBe(1)
    time++
    expect(await lookup()).toEqual({ status: 'rate-limited', retryAfterMs: 7000 })
    time += 7000
    expect(calls).toBe(2)
    expect((await lookup()).status).toBe('ok')
    expect(await lookup()).toEqual({ status: 'rate-limited', retryAfterMs: 5000 })
    expect(calls).toBe(3)
  })

  test('a busy request cannot extend scope, and revocation discards data arriving late', async () => {
    const deferred = Promise.withResolvers<Response>()
    const enrich = createPaperEnricher({ transport: () => deferred.promise })
    let visible = true
    const request = enrich(citation, { ...authorization(), canRead: () => visible })
    expect(await enrich({ arxiv: '2401.12345v1' }, authorization())).toEqual({ status: 'busy' })
    visible = false
    deferred.resolve(Response.json({ message }))
    expect(await request).toEqual({ status: 'unavailable' })
  })

  test('abort closes a stalled response body without returning a partial or expired record', async () => {
    const controller = new AbortController()
    const ready = Promise.withResolvers<void>()
    let cancelled = false
    const enrich = createPaperEnricher({
      transport: async () => new Response(new ReadableStream({
        pull() { ready.resolve() },
        cancel() { cancelled = true },
      })),
    })
    const request = enrich(citation, { ...authorization(), signal: controller.signal })
    await ready.promise
    controller.abort()
    expect(await request).toEqual({ status: 'cancelled' })
    expect(cancelled).toBe(true)
  }, 1000)

  test('an oversized stream is abandoned before a following chunk can be read', async () => {
    let closed = false
    const enrich = createPaperEnricher({ transport: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(1_048_577)) },
      cancel() { closed = true },
    })) })
    expect(await enrich(citation, authorization())).toEqual({ status: 'invalid' })
    expect(closed).toBe(true)
  })

  test('offline, missing, malformed, oversized and mismatched provider responses cannot be imported', async () => {
    const cases: [() => Response, EnrichmentResult['status']][] = [
      [() => { throw new Error('must not disclose provider details') }, 'offline'],
      [() => new Response(null, { status: 404 }), 'not-found'],
      [() => new Response(null, { status: 500 }), 'offline'],
      [() => new Response(null, { status: 429 }), 'rate-limited'],
      [() => new Response('{not JSON'), 'invalid'],
      [() => Response.json({ message: { ...message, DOI: '10.1234/other' } }), 'invalid'],
      [() => Response.json({ message }, { headers: { 'Content-Length': '1200000' } }), 'invalid'],
      [() => new Response('x'.repeat(1_048_577)), 'invalid'],
    ]
    for (const [respond, status] of cases) {
      const enrich = createPaperEnricher({ transport: async () => respond() })
      const result = await enrich(citation, authorization())
      expect(result.status).toBe(status)
      expect(result).not.toHaveProperty('citation')
    }
    for (const xml of ['<!DOCTYPE feed>' + atom, '<feed>oops', atom.replace('2401.12345', '2501.12345')]) {
      const enrich = createPaperEnricher({ transport: async () => new Response(xml) })
      expect(await enrich({ arxiv: '2401.12345' }, authorization())).toEqual({ status: 'invalid' })
    }
  })
})
