import { z } from 'zod/v4'
import { citationDoi, type IndexedPaper, type ResearchIndex } from '../../../../shared/researchIndex.js'
import { normalizeDoi } from '../../../../shared/researchIdentifiers.js'
import { paperRelevance } from './discover.js'
import { candidateGroups, comparableTitle } from './discoveryIdentity.js'
import { proxyFor, readMetadata, retryDelay } from './enrichment.js'

export type CitationSeed = { doi: string; title: string }
export type CitationResult = Omit<NonNullable<ResearchIndex['trail']>, 'seed'> & { items: IndexedPaper[] }

type Transport = (url: string, init: RequestInit) => Promise<Response>
type Options = { transport?: Transport; now?: () => number }
type Limit = { busy: boolean; next: number; throttled?: boolean }
const limits = new WeakMap<Transport, Limit>()
const entry = z.object({
  title: z.string().trim().min(1).max(512).regex(/^[^<>\p{C}]+$/u),
  year: z.int().min(1000).max(9999).nullish(),
  externalIds: z.object({ DOI: z.string().max(212) }),
})
const graph = entry.extend({
  references: z.array(z.unknown()).max(512),
  citations: z.array(z.unknown()).max(512),
})

function failed(status: Exclude<CitationResult['status'], 'ok'>, retryAt?: number): CitationResult {
  return { status, items: [], ...(retryAt !== undefined && { retryAt }) }
}

function graphDoi(value: string) {
  const doi = normalizeDoi(value)
  return doi && citationDoi(doi) && value.toLowerCase() === doi ? doi : undefined
}

function leads(seed: CitationSeed, term: string, body: string): CitationResult {
  const data = graph.parse(JSON.parse(body))
  if (graphDoi(data.externalIds.DOI) !== seed.doi || comparableTitle(seed.title) !== comparableTitle(data.title)) {
    return failed('unavailable')
  }
  const candidates: IndexedPaper[] = []
  const received = data.references.length + data.citations.length
  for (const direction of ['reference', 'citation'] as const) {
    const records = direction === 'reference' ? data.references : data.citations
    for (const item of records) {
      const parsed = entry.safeParse(item)
      if (!parsed.success) continue
      const { year, title, externalIds } = parsed.data
      const doi = graphDoi(externalIds.DOI)
      if (!doi || doi === seed.doi) continue
      candidates.push({ source: 'semanticscholar', direction, title, doi, matches: [], ...(year && { year }) })
    }
  }
  // Score titles against the original public subjects locally. A self-link,
  // incompatible identity or contradictory direction cannot fill a gap.
  const { groups, conflict } = candidateGroups(candidates)
  const score = paperRelevance(term)
  const compatible = groups.filter(group => group.every(row => row.direction === group[0]!.direction))
  const ranked = compatible.map(group => ({ item: group[0]!, value: score(group[0]!) }))
    .filter(row => row.value > 0).sort((a, b) => b.value - a.value)
  const items = (['reference', 'citation'] as const).flatMap(direction =>
    ranked.filter(row => row.item.direction === direction).slice(0, 2).map(row => row.item))
  if (items.length) return { status: 'ok', items }
  return failed(conflict || compatible.length !== groups.length || received > candidates.length ? 'unavailable' : 'empty')
}

// One anonymous metadata-only GET, bounded by the caller's active research
// lease and timeout. Never follow returned URLs, page, retry or send a title.
export async function discoverCitations(
  seed: CitationSeed, term: string, signal: AbortSignal, options: Options = {},
): Promise<CitationResult> {
  if (signal.aborted || !citationDoi(seed.doi)) return failed('unavailable')
  const transport: Transport = options.transport ?? fetch
  const now = options.now ?? Date.now
  const limit = limits.get(transport) ?? { busy: false, next: 0 }
  if (limit.busy || now() < limit.next) {
    return failed(limit.throttled ? 'rate' : 'poll', Math.max(limit.next, now() + Number(limit.busy) * 1000))
  }
  limit.busy = true
  limits.set(transport, limit)
  const fields = 'title,externalIds,references.title,references.year,references.externalIds,' +
    'citations.title,citations.year,citations.externalIds'
  const url = 'https://api.semanticscholar.org/graph/v1/paper/DOI:' + encodeURIComponent(seed.doi) + '?fields=' + fields
  let response: Response | undefined
  try {
    const proxy = options.transport ? {} : await proxyFor(url)
    signal.throwIfAborted()
    limit.next = now() + 1000
    limit.throttled = false
    response = await transport(url, {
      ...proxy, method: 'GET', signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      headers: { Accept: 'application/json', 'User-Agent': 'cloudspire-desktop' },
    })
    signal.throwIfAborted()
    const retry = response.headers.get('retry-after')
    if (response.status === 429 || (!response.ok && retry)) {
      const received = now()
      limit.next = Math.max(limit.next, received + retryDelay(retry, received))
      limit.throttled = true
      return failed('rate', limit.next)
    }
    if (!response.ok) return failed(response.status >= 500 ? 'network' : 'unavailable')
    const body = await readMetadata(response, () => !signal.aborted, signal)
    signal.throwIfAborted()
    return leads(seed, term, body)
  } catch {
    return failed(!response && !signal.aborted ? 'network' : 'unavailable')
  } finally {
    limit.busy = false
    if (response && !response.bodyUsed) void response.body?.cancel().catch(() => {})
  }
}
