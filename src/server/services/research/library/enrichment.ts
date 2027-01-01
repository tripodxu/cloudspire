import { z } from 'zod/v4'
import { citationSchema, normalizeArxiv, normalizeDoi, type Citation } from './bibliography.js'
import { matchesArxivDoi } from './discoveryIdentity.js'

type Provider = 'crossref' | 'arxiv'
type Transport = (url: string, init: RequestInit) => Promise<Response>
type Authorization = {
  network: boolean
  signal: AbortSignal
  canRead: () => boolean
  provider?: Provider
}
export type EnrichmentResult =
  | { status: 'ok'; citation: Citation }
  | { status: 'rate-limited'; retryAfterMs: number }
  | { status: 'offline' | 'cancelled' | 'unavailable' | 'not-found' | 'invalid' | 'busy' }

const text = z.string().trim().min(1)
const strings = z.array(text).optional()
const date = z.object({ 'date-parts': z.array(z.array(z.number().int())) }).optional()

// Parse only bibliographic fields. No attachments, private queries, provider
// HTML, JATS abstracts, external links or response bodies are copied verbatim.
export const crossrefRecord = z.object({
  DOI: text, title: z.array(text).min(1), type: text.optional(), subtype: text.optional(),
  URL: text.optional(),
  author: z.array(z.object({ name: text.optional(), given: text.optional(), family: text.optional() })).optional(),
  'container-title': strings, subject: strings, event: z.object({ name: text.optional() }).optional(),
  published: date, 'published-print': date, 'published-online': date, issued: date,
  volume: text.optional(), issue: text.optional(), page: text.optional(),
  ISBN: strings, ISSN: strings, publisher: text.optional(),
})

export function crossrefDoi(row: z.infer<typeof crossrefRecord>) {
  const doi = normalizeDoi(row.DOI)
  if (!doi || !row.DOI.startsWith('10.') || /\/\.{1,2}(?:\/|$)|[<>]/u.test(doi)) return
  if (row.URL && (!/^https?:\/\/(?:dx\.|www\.)?doi\.org\//iu.test(row.URL) || normalizeDoi(row.URL) !== doi)) return
  return doi
}

function fromCrossref(body: string, requested: string): Citation {
  const { message } = z.object({ status: z.literal('ok').optional(), message: crossrefRecord }).parse(JSON.parse(body))
  if (crossrefDoi(message) !== requested) throw new SyntaxError()
  const published = message['published-print'] ?? message.published ?? message['published-online'] ?? message.issued
  const venue = message['container-title']?.[0]
  const conferencePaper = message.type === 'proceedings-article'
  return {
    source: 'crossref', doi: requested, title: message.title[0],
    kind: message.type === 'posted-content' && message.subtype === 'preprint' ? 'preprint'
      : conferencePaper ? 'inproceedings' : message.type === 'journal-article' ? 'article' : undefined,
    authors: message.author?.map(a => a.name ?? [a.family, a.given].filter(Boolean).join(', ')).filter(Boolean),
    year: published?.['date-parts'][0]?.[0], keywords: message.subject,
    journal: message.type === 'journal-article' ? venue : undefined,
    conference: message.event?.name ?? (conferencePaper ? venue : undefined),
    volume: message.volume, issue: message.issue, pages: message.page, publisher: message.publisher,
    isbn: message.ISBN?.[0], issn: message.ISSN?.[0],
  }
}

export const atomEntry = z.object({
  id: text, title: text, summary: text.optional(), published: text.optional(),
  author: z.array(z.object({ name: text })).optional(), doi: text.optional(),
}).transform((row, ctx) => {
  const arxiv = normalizeArxiv(row.id)
  const doi = normalizeDoi(row.doi ?? '')
  if (!arxiv || !/^https?:\/\/(?:www\.)?arxiv\.org\/abs\/[^?#]+$/iu.test(row.id) || !matchesArxivDoi(arxiv, doi)) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent arXiv identifier' })
    return z.NEVER
  }
  return { ...row, arxiv, doi }
})

async function fromArxiv(body: string, requested: string): Promise<Citation | null> {
  if (/<!DOCTYPE|<!ENTITY/iu.test(body)) throw new SyntaxError()
  const { XMLParser } = await import('fast-xml-parser')
  const parser = new XMLParser({
    removeNSPrefix: true, parseTagValue: false, maxNestedTags: 24,
    isArray: name => name === 'author' || name === 'entry',
  })
  const { feed } = z.object({ feed: z.object({ entry: z.array(atomEntry).max(1).optional() }) })
    .parse(parser.parse(body, true))
  const entry = feed.entry?.[0]
  if (!entry) return null
  const { arxiv, doi } = entry
  if (arxiv !== requested && arxiv.replace(/v\d+$/u, '') !== requested) throw new SyntaxError()
  const year = entry.published?.match(/^(\d{4})-/u)?.[1]
  return {
    source: 'arxiv', arxiv, doi, title: entry.title.replace(/\s+/gu, ' '),
    authors: entry.author?.map(author => author.name), year: year ? Number(year) : undefined,
    abstract: entry.summary, url: 'https://arxiv.org/abs/' + arxiv,
  }
}

const maxBodyBytes = 1024 * 1024

export async function readMetadata(response: Response, allowed: () => boolean, signal: AbortSignal): Promise<string> {
  if (!response.body || Number(response.headers.get('content-length')) > maxBodyBytes) throw new RangeError()
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let body = ''
  try {
    while (allowed() && !signal.aborted) {
      const chunk = await reader.read()
      if (chunk.done) return body + decoder.decode()
      bytes += chunk.value.length
      if (bytes > maxBodyBytes) throw new RangeError()
      body += decoder.decode(chunk.value, { stream: true })
    }
    throw new Error('unavailable')
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export function retryDelay(header: string | null, now: number) {
  const number = header && /^\d+$/u.test(header) ? Number(header) * 1000 : NaN
  const delay = Number.isFinite(number) ? number : Date.parse(header ?? '') - now
  return delay >= 0 ? Math.min(delay, Number.MAX_SAFE_INTEGER - now) : 60_000
}

export function crossrefInterval(headers: Headers) {
  const count = Number(headers.get('x-rate-limit-limit'))
  const interval = headers.get('x-rate-limit-interval')?.match(/^(\d+(?:\.\d+)?)s$/iu)
  return count > 0 && interval ? Math.ceil(Number(interval[1]) * 1000 / count) : 0
}

export async function proxyFor(url: string) {
  const { getNetworkProxyFetchOptions, loadNetworkSettings } = await import('../../networkSettings.js')
  const options = getNetworkProxyFetchOptions(await loadNetworkSettings(), url)
  return typeof Bun !== 'undefined' && !options.proxy ? { ...options, proxy: false as const } : options
}

/** Keep a single instance on the server. One user action permits at most one
 * request. A rate limit produces a receipt, never a background retry. */
export function createPaperEnricher(options: { transport?: Transport; now?: () => number } = {}) {
  const now = options.now ?? Date.now
  const next = { arxiv: 0, crossref: 0 }
  let busy = false
  return async function enrich(citation: Citation, auth: Authorization): Promise<EnrichmentResult> {
    const allowed = () => {
      try {
        return !auth.signal.aborted && auth.network === true && auth.canRead() === true
      } catch {
        return false
      }
    }
    const denied = (): EnrichmentResult => ({ status: auth.signal.aborted ? 'cancelled' : 'unavailable' })
    if (!allowed()) return denied()
    const provider = auth.provider ?? (citation.arxiv ? 'arxiv' : 'crossref')
    if (provider !== 'arxiv' && provider !== 'crossref') return { status: 'invalid' }
    const arxiv = provider === 'arxiv'
    const id = arxiv ? normalizeArxiv(citation.arxiv ?? '') : normalizeDoi(citation.doi ?? '')
    if (!id) return { status: 'invalid' }
    if (busy) return { status: 'busy' }
    const remaining = next[provider] - now()
    if (remaining > 0) return { status: 'rate-limited', retryAfterMs: remaining }
    const url = arxiv ? 'https://export.arxiv.org/api/query?id_list=' + encodeURIComponent(id) + '&max_results=1'
      : 'https://api.crossref.org/works/' + encodeURIComponent(id)
    const signal = AbortSignal.any([auth.signal, AbortSignal.timeout(10_000)])
    let response: Response | undefined
    busy = true
    try {
      const proxy = options.transport ? {} : await proxyFor(url)
      if (!allowed()) return denied()
      signal.throwIfAborted()
      const start = now()
      next[provider] = start + (arxiv ? 3000 : 1000)
      const transport: Transport = options.transport ?? fetch
      response = await transport(url, {
        ...proxy, signal, method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { Accept: arxiv ? 'application/atom+xml' : 'application/json', 'User-Agent': 'cloudspire-desktop' },
      })
      const received = now()
      if (!arxiv) next[provider] = Math.max(next[provider], start + crossrefInterval(response.headers))
      const retry = response.headers.get('retry-after')
      if (response.status === 429 || (!response.ok && retry)) {
        next[provider] = Math.max(next[provider], received + retryDelay(retry, received))
        return allowed() ? { status: 'rate-limited', retryAfterMs: next[provider] - received } : denied()
      }
      if (!allowed()) return denied()
      if (response.status === 404) return { status: 'not-found' }
      if (!response.ok) return { status: 'offline' }
      const body = await readMetadata(response, allowed, signal)
      if (!allowed()) return denied()
      signal.throwIfAborted()
      try {
        const record = arxiv ? await fromArxiv(body, id) : fromCrossref(body, id)
        if (!allowed()) return denied()
        if (!record) return { status: 'not-found' }
        const defined = Object.entries(record).filter(([, v]) => v !== undefined && (!Array.isArray(v) || v.length))
        return { status: 'ok', citation: citationSchema.parse(Object.fromEntries(defined)) }
      } catch {
        return allowed() ? { status: 'invalid' } : denied()
      }
    } catch (error) {
      if (!allowed()) return denied()
      return { status: error instanceof RangeError ? 'invalid' : 'offline' }
    } finally {
      busy = false
      if (!response?.bodyUsed) void response?.body?.cancel().catch(() => {})
    }
  }
}
