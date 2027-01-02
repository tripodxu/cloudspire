import { z } from 'zod/v4'
import { researchConcepts } from '../../../../shared/researchTopics.js'
import { candidateGroups } from './discoveryIdentity.js'
import { atomEntry, crossrefDoi, crossrefInterval, crossrefRecord, proxyFor, readMetadata, retryDelay } from './enrichment.js'
import { projectionFor } from './textMatch.js'

export type DiscoveredPaper = {
  title: string
  url: string
  doi?: string
  arxiv?: string
  authors?: string[]
  year?: number
  abstract?: string
  source: 'crossref' | 'arxiv'
}

export type Discovery = {
  status: 'ok' | 'empty' | 'rate' | 'poll' | 'network' | 'unavailable' | 'invalid'
  items: DiscoveredPaper[]
  retryAt?: number
  // Private to the paired lookups in a single turn. Never cache terms or
  // carry a connection failure into an unrelated user's next search.
  followUp?: { skipCrossref: 'network' | 'rate'; retryAt?: number; waitMs: number }
}

type Transport = (url: string, init: RequestInit) => Promise<Response>
type Options = { transport?: Transport; now?: () => number; timeoutMs?: number; followUp?: Discovery['followUp'] }
type Provider = DiscoveredPaper['source']
type Limit = { busy: boolean; next: number; throttled?: boolean }
const limits = new WeakMap<Transport, Record<Provider, Limit>>()
const maxRows = 12

// This is a final boundary for one already-public search phrase, never a
// sanitizer for a transcript. Reject the whole phrase if it looks private.
function publicPhrase(input: string) {
  if (typeof input !== 'string' || input.length > 220 || /\p{C}|\p{Zl}|\p{Zp}/u.test(input)) return
  const value = input.normalize('NFKC').trim().replace(/ +/gu, ' ')
  if (value.length > 220 || !/^[\p{L}\p{M}\p{N} '’_+(),.–-]+$/u.test(value) ||
      !/\p{L}.*[\p{L}\p{N}]/u.test(value) || /(?:\.\.|\.\p{L}[\p{L}\d-]+|\b\d+(?:\.\d+){3}\b)/u.test(value) ||
      /(?:^|[^a-z\d])(?:bearer|token|password|passwd|secret|api[ _-]?key|authorization|private[ _-]?key|access[ _-]?key)(?![a-z\d])/iu.test(value) ||
      /\b(?:sk-|gh[pousr]_|github_pat_|AKIA|ASIA|AIza|xox[baprs]-)[a-z0-9_-]{6,}|[a-z0-9_]{32,}/iu.test(value)) return
  return value
}

function endpoint(provider: Provider, query: string) {
  if (provider === 'crossref') {
    const params = new URLSearchParams({ 'query.title': query, rows: String(maxRows), select: 'DOI,title,URL,type,author,issued,abstract' })
    return 'https://api.crossref.org/works?' + params
  }
  const terms = query.split(' ').map(word => 'all:"' + word + '"').join(' AND ')
  const params = new URLSearchParams({ search_query: terms, start: '0', max_results: String(maxRows) })
  return 'https://export.arxiv.org/api/query?' + params
}

function plain(value: string) {
  const text = value.replace(/\s+/gu, ' ').trim()
  return text && text.length <= 512 && !/[<>\p{C}]/u.test(text) ? text : undefined
}

function metadata(names?: string[], year?: number) {
  const authors = names?.slice(0, 16).map(plain).filter((name): name is string => !!name)
  return { ...(authors?.length && { authors }), ...(year && year >= 1000 && year <= 9999 && { year }) }
}

// The index's abstract is a lead, never full-text evidence. Only extract
// ordered character data from a small set of JATS prose elements.
function prose(nodes: unknown, depth = 0): string {
  if (depth > 16 || !Array.isArray(nodes)) throw new SyntaxError()
  let text = ''
  for (const node of nodes) {
    for (const [tag, child] of Object.entries(node)) {
      if (tag === '#text' && typeof child === 'string') text += child
      else if (/^(?:abstract|sec|title|p|break)$/u.test(tag)) text += ' ' + prose(child, depth + 1) + ' '
      else if (/^(?:italic|bold|sup|sub|i|b|em|strong|sc|named-content|xref)$/u.test(tag)) text += prose(child, depth + 1)
      else throw new SyntaxError()
    }
  }
  return text
}

async function summary(value: string | undefined, jats: boolean): Promise<{ abstract?: string }> {
  if (!value || value.length > 16_384 || /<!|<\?/u.test(value)) return {}
  try {
    let text = value
    if (jats && /[<]|&(?:amp|quot|apos|lt|gt|#\d+);/u.test(value)) {
      const { XMLParser } = await import('fast-xml-parser')
      const parser = new XMLParser({
        preserveOrder: true, removeNSPrefix: true, trimValues: false, parseTagValue: false, maxNestedTags: 16,
      })
      text = prose(parser.parse('<abstract>' + value + '</abstract>', true))
    }
    text = text.replace(/\s+/gu, ' ').trim()
    if (text.length < 24 || /[<>\p{C}]/u.test(text)) return {}
    return { abstract: text.length > 1200 ? text.slice(0, 1199).replace(/[\uD800-\uDBFF]$/u, '') + '…' : text }
  } catch {
    return {}
  }
}

const crossref = crossrefRecord.extend({ abstract: z.unknown().optional() })
async function parseCrossref(body: string): Promise<DiscoveredPaper[]> {
  const { message } = z.object({
    status: z.literal('ok').optional(), message: z.object({ items: z.array(z.unknown()).max(32) }),
  }).parse(JSON.parse(body))
  const papers: DiscoveredPaper[] = []
  let excluded = 0
  for (const item of message.items) {
    const parsed = crossref.safeParse(item)
    if (!parsed.success) continue
    const row = parsed.data
    if (row.type && !['journal-article', 'proceedings-article', 'posted-content', 'book-chapter'].includes(row.type)) {
      excluded++
      continue
    }
    const doi = crossrefDoi(row)
    const title = plain(row.title[0]!)
    if (!title || !doi) continue
    const authors = row.author?.map(a => a.name ?? [a.family, a.given].filter(Boolean).join(', '))
    const date = row.issued ?? row.published ?? row['published-print'] ?? row['published-online']
    const url = 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/')
    const lead = await summary(typeof row.abstract === 'string' ? row.abstract : undefined, true)
    papers.push({ title, doi, url, source: 'crossref', ...metadata(authors, date?.['date-parts'][0]?.[0]), ...lead })
  }
  // Excluded types are a valid empty search. A non-empty page with no
  // interpretable record cannot establish that the search found nothing.
  if (!papers.length && message.items.length > excluded) throw new SyntaxError()
  return papers
}

async function parseArxiv(body: string): Promise<DiscoveredPaper[]> {
  if (/<!DOCTYPE|<!ENTITY/iu.test(body)) throw new SyntaxError()
  const { XMLParser } = await import('fast-xml-parser')
  const parser = new XMLParser({
    removeNSPrefix: true, parseTagValue: false, maxNestedTags: 24,
    isArray: name => name === 'author' || name === 'entry',
  })
  const { feed } = z.object({ feed: z.union([z.literal(''), z.object({ entry: z.array(z.unknown()).max(32).optional() })]) })
    .parse(parser.parse(body, true))
  const papers: DiscoveredPaper[] = []
  for (const item of (feed && feed.entry) || []) {
    const parsed = atomEntry.safeParse(item)
    if (!parsed.success) continue
    const row = parsed.data
    const { arxiv, doi } = row
    const title = plain(row.title)
    if (!title) continue
    papers.push({ title, arxiv, url: 'https://arxiv.org/abs/' + arxiv, source: 'arxiv', ...(doi && { doi }),
      ...metadata(row.author?.map(a => a.name), Number(row.published?.match(/^(\d{4})-/u)?.[1])),
      ...await summary(row.summary, false) })
  }
  if (!papers.length && feed && feed.entry?.length) throw new SyntaxError()
  return papers
}

function terms(text: string) {
  const words = projectionFor(text).match(/[\p{L}\p{N}]+/gu) ?? []
  return words.flatMap(term => {
    if (/^\p{Script=Han}{3,}$/u.test(term)) {
      const chars = [...term]
      return chars.slice(1).map((next, i) => chars[i]! + next)
    }
    if (/^(?:a|an|and|of|the|in|on|for|to|with)$/u.test(term)) return []
    return [term.replace(/^([a-z]{3,})ies$/u, '$1y').replace(/^([a-z]{2,}[^isu])s$/u, '$1')]
  })
}

function indexTerms(text: string) {
  const words = new Set(terms(text))
  for (const topic of researchConcepts(text)) {
    words.add(topic)
    for (const word of terms(topic)) words.add(word)
  }
  return words
}

// A follow-up angle can change ordering, but it cannot qualify unrelated
// articles by itself. Count distinct concepts, not word frequency. Keep
// title matches stronger than context from a bounded index abstract.
export function paperRelevance(query: string) {
  const words = terms(query)
  const angle = words.length > 1 && /^(?:uncertainty|evaluation|mechanism)$/u.test(words.at(-1)!) ? words.pop() : undefined
  const subjects = [...new Map(words.map(word => [researchConcepts(word)[0] ?? word, word] as const))]
  // A single compound heading names one concept. Losing its qualifier can
  // change the variable entirely. Mixed queries still permit partial hits.
  const heading = words.join(' ')
  const minimum = subjects.length > 2 && researchConcepts(heading).includes(heading) ? subjects.length : Math.min(2, subjects.length)
  return (paper: Pick<DiscoveredPaper, 'title' | 'abstract'>) => {
    if (!minimum) return 0
    const title = indexTerms(paper.title)
    const missing = subjects.filter(([topic, word]) => !title.has(topic) && !title.has(word))
    const hits = subjects.length - missing.length
    const angleHit = angle && title.has(angle)
    if (!hits && !angleHit) return 0
    const lead = paper.abstract && (missing.length || (angle && !angleHit)) ? indexTerms(paper.abstract) : undefined
    const context = lead ? missing.filter(([topic, word]) => lead.has(topic) || lead.has(word)).length : 0
    if (hits + context < minimum) return 0
    return 4 * hits + Math.min(2, context) + (angleHit ? 2 : angle && lead?.has(angle) ? 1 : 0)
  }
}

function rank(query: string, papers: DiscoveredPaper[]): Discovery {
  const score = paperRelevance(query)
  const { groups, conflict } = candidateGroups(papers)
  const ranked = groups.map(group => {
    // Score each edition's own title and abstract. Prefer both identifiers
    // only to break a tie, never copy a DOI or summary between revisions.
    let paper = group[0]!
    let hits = score(paper)
    for (const row of group.slice(1)) {
      const candidate = score(row)
      if (candidate > hits || candidate === hits && row.doi && row.arxiv && !(paper.doi && paper.arxiv)) {
        paper = row
        hits = candidate
      }
    }
    return { paper, hits }
  }).sort((a, b) => b.hits - a.hits)
  const items = ranked.filter(item => item.hits > 0).slice(0, 5).map(item => item.paper)
  return { status: items.length ? 'ok' : conflict ? 'unavailable' : 'empty', items }
}

function failure(status: Exclude<Discovery['status'], 'ok'>, retryAt?: number): Discovery {
  return { status, items: [], ...(retryAt !== undefined && { retryAt }) }
}

async function search(provider: Provider, query: string, parent: AbortSignal, options: Options, limit: Limit): Promise<Discovery> {
  const now = options.now ?? Date.now
  const interval = provider === 'arxiv' ? 3000 : 1000
  if (limit.busy || now() < limit.next) {
    return failure(limit.throttled ? 'rate' : 'poll', Math.max(limit.next, now() + Number(limit.busy) * interval))
  }
  const url = endpoint(provider, query)
  const timeout = Number.isFinite(options.timeoutMs) ? Math.min(10_000, Math.max(1, options.timeoutMs!)) : 5000
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)])
  const stopped = () => failure(parent.aborted ? 'unavailable' : 'network')
  async function request(): Promise<Discovery> {
    let response: Response | undefined
    try {
      const proxy = options.transport ? {} : await proxyFor(url)
      signal.throwIfAborted()
      const start = now()
      limit.next = start + interval
      limit.throttled = false
      const transport: Transport = options.transport ?? fetch
      response = await transport(url, {
        ...proxy, method: 'GET', signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        headers: { Accept: provider === 'arxiv' ? 'application/atom+xml' : 'application/json', 'User-Agent': 'cloudspire-desktop' },
      })
      signal.throwIfAborted()
      if (provider === 'crossref') limit.next = Math.max(limit.next, start + crossrefInterval(response.headers))
      const retry = response.headers.get('retry-after')
      if (response.status === 429 || (!response.ok && retry)) {
        const received = now()
        limit.next = Math.max(limit.next, received + retryDelay(retry, received))
        limit.throttled = true
        return failure('rate', limit.next)
      }
      if (!response.ok) return failure(response.status >= 500 ? 'network' : 'unavailable')
      const body = await readMetadata(response, () => !signal.aborted, signal)
      signal.throwIfAborted()
      const records = provider === 'crossref' ? await parseCrossref(body) : await parseArxiv(body)
      if (signal.aborted) return stopped()
      return rank(query, records)
    } catch {
      return !response || signal.aborted ? stopped() : failure('unavailable')
    } finally {
      if (response && !response.bodyUsed) void response.body?.cancel().catch(() => {})
    }
  }
  // A proxy/configuration read or transport might finish late. Its result
  // must never extend the caller's deadline or start a second request.
  const cancelled = Promise.withResolvers<Discovery>()
  const cancel = () => cancelled.resolve(stopped())
  limit.busy = true
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([request(), cancelled.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
    limit.busy = false
  }
}

/** Candidate metadata only. The caller owns consent and public query extraction. */
export async function discoverPapers(query: string, signal: AbortSignal, options: Options = {}): Promise<Discovery> {
  const phrase = publicPhrase(query)
  if (!phrase) return failure('invalid')
  if (signal.aborted) return failure('unavailable')
  const transport = options.transport ?? fetch
  let slots = limits.get(transport)
  if (!slots) {
    slots = { crossref: { busy: false, next: 0 }, arxiv: { busy: false, next: 0 } }
    limits.set(transport, slots)
  }
  const now = options.now ?? Date.now
  const prior = options.followUp
  const primary = prior && (prior.skipCrossref === 'network' || (prior.retryAt ?? 0) > now())
    ? failure(prior.skipCrossref, prior.retryAt)
    : await search('crossref', phrase, signal, options, slots.crossref)
  if (signal.aborted) return failure('unavailable')
  if (primary.status === 'ok') return primary
  const fallback = await search('arxiv', phrase, signal, options, slots.arxiv)
  if (signal.aborted) return failure('unavailable')
  if (fallback.status === 'ok') {
    // The second angle can use the working index without paying a second
    // timeout. Only wait out the remaining interval from the last start.
    if (!prior && (primary.status === 'network' ||
        primary.status === 'rate' && (primary.retryAt ?? 0) > slots.arxiv.next)) {
      fallback.followUp = { skipCrossref: primary.status, waitMs: Math.max(0, slots.arxiv.next - now()),
        ...(primary.retryAt !== undefined && { retryAt: primary.retryAt }) }
    }
    return fallback
  }
  const next = Math.min(primary.retryAt ?? Infinity, fallback.retryAt ?? Infinity)
  if (primary.status === 'rate' || fallback.status === 'rate') return failure('rate', next)
  if (primary.status === 'network' || fallback.status === 'network') return failure('network')
  if (primary.status === 'poll' || fallback.status === 'poll') return failure('poll', next)
  return primary.status === 'empty' && fallback.status === 'empty' ? failure('empty') : failure('unavailable')
}
