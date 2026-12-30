import { z } from 'zod/v4'
import { normalizeArxiv, normalizeDoi, paperUrl } from '../../shared/researchIdentifiers.js'
import { fingerprint } from '../../services/research/context/history.js'
import type { StudyReceipt } from './receipts.js'

export const plannedSearch = z.strictObject({
  angle: z.enum(['primary', 'alternative', 'counter', 'citation']),
  query: z.string().min(2).max(240),
})

type Goals = readonly { id: string, searches?: z.infer<typeof plannedSearch>[] }[]

export function validSearches(purpose: string, goals: Goals) {
  const queries = goals.flatMap(goal => (goal.searches ?? []).map(item => item.query.trim()))
  return !queries.length || (purpose === 'literature' && queries.length <= 8 &&
    queries.every(query => query.length >= 2 && !/[\r\n]/.test(query)) && new Set(queries).size === queries.length)
}

export function searchKey(query: string) {
  return fingerprint(['WebSearch', query.trim()])
}

// A plan is not proof of execution. Match only subsequent paired calls and
// report the latest attempt without erasing earlier failures or leaking terms.
export function searchProgress(goals: Goals, receipts: StudyReceipt[], since: number, truncated: boolean) {
  return goals.flatMap(({ id, searches }) => (searches ?? []).map(({ angle, query }, index) => {
    const key = searchKey(query)
    const runs = receipts.filter(row => row.started > since && row.queryKey === key)
    const latest = runs.at(-1)
    const search = latest?.search
    const status = !latest ? (truncated ? 'unavailable' : 'notRun')
      : latest.state === 'failed' ? 'failed'
      : !search ? 'unavailable'
      : search.partial ? 'partial'
      : search.hits.length ? 'hits' : 'empty'
    return {
      objective: id, angle, position: index + 1, status, attempts: runs.length,
      failures: runs.filter(row => row.state === 'failed').length,
      ...(latest && { receipt: latest.id }),
      ...(search && { hits: search.hits.length }),
      ...(search?.hits[0] && { firstHit: search.hits[0].hit }),
    }
  }))
}

type Hit = { key: string; kind: 'doi' | 'arxiv' | 'pmid' | 'page'; hit: number }

// A family key helps prioritize reading. It grants no permission and never
// supplies a publication identifier, original passage or independent vote.
function identify(raw: string, hit: number): Hit | undefined {
  const url = paperUrl(raw)
  if (!url) return
  const arxiv = normalizeArxiv(raw)
  if (arxiv) return { hit, kind: 'arxiv', key: fingerprint(['arxiv', arxiv.replace(/v\d+$/, '')]) }
  const doi = normalizeDoi(raw)
  if (doi) return { hit, kind: 'doi', key: fingerprint(['doi', doi]) }
  const pmid = url.hostname === 'pubmed.ncbi.nlm.nih.gov' && /^\/([1-9]\d{0,8})\/?$/.exec(url.pathname)
  if (pmid) return { hit, kind: 'pmid', key: fingerprint(['pmid', pmid[1]]) }
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_\w+|gclid|fbclid)$/i.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  return { hit, kind: 'page', key: fingerprint(['page', url.href]) }
}

// Free text can say "Links:" too. Intersect the actual structured groups
// with the model-visible lines. Do not copy hidden or truncated results.
export function visibleSearch(text: string, query: unknown, result: Record<string, unknown>) {
  if (typeof query !== 'string' || result.query !== query || !Array.isArray(result.results)) return
  const lines = text.split(/\r?\n/u)
  const lists = lines.filter(line => line.startsWith('Links: '))
  const hits: Hit[] = []
  let position = 0, pageIndex = 0, empty = false, partial = false
  for (const page of result.results) {
    if (typeof page === 'string') {
      if ((page === 'Partial search. Unusable links omitted.' || page === 'Partial web search. Some results were unavailable.') &&
          lines.includes(page)) partial = true
      continue
    }
    if (!Array.isArray(page?.content)) continue
    if (!page.content.length) { empty = true; continue }
    // Parse only bounded visible text, never serialize hidden metadata.
    const line = lists[pageIndex++]
    if (!line) return
    let group: unknown
    try { group = JSON.parse(line.slice('Links: '.length)) } catch { return }
    if (!Array.isArray(group) || group.length !== page.content.length) return
    for (const [i, item] of group.entries()) {
      const expected = page.content[i]
      if (typeof item?.url !== 'string' || typeof item.title !== 'string' ||
          item.url !== expected?.url || item.title !== expected.title || item.summary !== expected.summary) return
      const hit = identify(item.url, ++position)
      if (hit) hits.push(hit)
      else partial = true
    }
  }
  if (pageIndex !== lists.length) return
  if (hits.length || (!position && empty && text.startsWith('No links found.'))) return { hits, partial }
}

export function discoverySummary(receipts: StudyReceipt[], truncated: boolean) {
  const searches = receipts.filter(row => row.tool === 'WebSearch')
  type Pointer = { receipt: string; hit: number }
  const works = new Map<string, { kind: Hit['kind']; ranks: Map<string, Pointer> }>()
  let failed = 0, empty = 0, unavailable = 0, partial = 0
  for (const row of searches) {
    if (row.state === 'failed') { failed++; continue }
    if (!row.search) { unavailable++; continue }
    if (!row.search.hits.length) empty++
    if (row.search.partial) partial++
    for (const { key, hit, kind } of row.search.hits) {
      const item = works.get(key) ?? { kind, ranks: new Map<string, Pointer>() }
      // Changing a domain filter does not turn the same terms into another vote.
      const query = row.queryKey ?? row.requestDigest
      const earlier = item.ranks.get(query)
      if (!earlier || hit < earlier.hit) item.ranks.set(query, { receipt: row.id, hit })
      works.set(key, item)
    }
  }
  // Reciprocal rank fusion. Repeated requests and several versions from
  // one results list contribute only their best rank, not additional votes.
  const ranked = [...works.values()].map(({ kind, ranks }) => {
    const pointers = [...ranks.values()].sort((a, b) => a.hit - b.hit)
    const score = pointers.reduce((sum, p) => sum + 1 / (60 + p.hit), 0)
    return { score, lead: { kind, queries: ranks.size, ...pointers[0]!, also: pointers.slice(1, 3) } }
  }).sort((a, b) => b.score - a.score)
  const leads = ranked.slice(0, 10).map(item => item.lead)
  return {
    searches: searches.length, failed, empty, unavailable, partial, candidates: works.size, leads,
    incomplete: truncated || !searches.length || !!(failed || unavailable || partial) || works.size > leads.length,
    omitted: works.size - leads.length,
    next: leads.length
      ? 'Leads only. Hit is 1-based across the Links lists in that search receipt. Check original versions, methods and contrary results. Query overlap is not corroboration.'
      : 'No ranked leads. Check permitted local originals, synonyms and cited or citing papers. A missing result is not evidence of absence.',
  }
}
