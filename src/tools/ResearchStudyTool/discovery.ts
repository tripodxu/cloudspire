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

type Direction = ReturnType<typeof searchProgress>[number]
type Pointer = { receipt: string; hit: number }
type Candidate = {
  kind: Hit['kind']
  ranks: Map<string, Pointer>
  directions: Map<Direction, Pointer & { query: string }>
}

// An overlapping result list must not push the one alternative source out
// of view. Reserve at most one work per planned query before global fusion.
// Matching can move a prior choice when a later query has no other work.
// There are at most eight directions. A search angle is not a paper's stance.
function readingAssignments(works: Candidate[], screening: Direction[]) {
  const choices = new Map(screening.map(direction => [direction, works
    .filter(work => work.directions.has(direction))
    .sort((a, b) => a.directions.size - b.directions.size ||
      a.directions.get(direction)!.hit - b.directions.get(direction)!.hit)]))
  const picked = new Map<Candidate, Direction>()
  function assign(direction: Direction, seen: Set<Candidate>): boolean {
    const options = choices.get(direction)!
    const free = options.find(work => !picked.has(work))
    if (free) {
      picked.set(free, direction)
      return true
    }
    for (const work of options) {
      if (seen.has(work)) continue
      seen.add(work)
      if (assign(picked.get(work)!, seen)) {
        picked.set(work, direction)
        return true
      }
    }
    return false
  }
  for (const direction of screening) assign(direction, new Set())
  return picked
}

export function discoverySummary(
  receipts: StudyReceipt[], truncated: boolean, screening: Direction[] = [], detail: 'summary' | 'standard' | 'full' = 'standard',
) {
  const searches = receipts.filter(row => row.tool === 'WebSearch')
  const planned = new Map(screening.map(row => [row.receipt, row]))
  const works = new Map<string, Candidate>()
  let failed = 0, empty = 0, unavailable = 0, partial = 0, visibleHits = 0
  for (const row of searches) {
    if (row.state === 'failed') { failed++; continue }
    if (!row.search) { unavailable++; continue }
    if (!row.search.hits.length) empty++
    if (row.search.partial) partial++
    const direction = planned.get(row.id)
    const query = row.queryKey ?? row.requestDigest
    for (const { key, hit, kind } of row.search.hits) {
      visibleHits++
      const item: Candidate = works.get(key) ?? { kind, ranks: new Map(), directions: new Map() }
      // Only the latest paired post-plan attempt may represent a direction.
      // A repeated request still contributes only its best rank to fusion.
      if (direction && !item.directions.has(direction)) item.directions.set(direction, { receipt: row.id, hit, query })
      const earlier = item.ranks.get(query)
      if (!earlier || hit < earlier.hit) item.ranks.set(query, { receipt: row.id, hit })
      works.set(key, item)
    }
  }
  const pool = [...works.values()]
  const assignments = readingAssignments(pool, screening)
  const limit = detail === 'summary' ? Math.max(3, assignments.size) : detail === 'full' ? 20 : 10
  const ranked = pool.map(work => {
    let score = 0
    for (const { hit } of work.ranks.values()) score += 1 / (60 + hit)
    const planned = assignments.get(work)
    return { work, score, planned, priority: planned ? screening.indexOf(planned) : screening.length }
  }).sort((a, b) => a.priority - b.priority || b.score - a.score)
  const leads = ranked.slice(0, limit).map(({ work, planned }) => {
    const selected = planned && work.directions.get(planned)
    const pointers = [...work.ranks].filter(([query]) => query !== selected?.query)
      .map(([, link]) => link).sort((a, b) => a.hit - b.hit)
    const { receipt, hit } = selected ?? pointers.shift()!
    return { kind: work.kind, queries: work.ranks.size, receipt, hit,
      ...(planned && { planned: { objective: planned.objective, angle: planned.angle, position: planned.position } }),
      ...(detail !== 'summary' && { also: pointers.slice(0, 2) }) }
  })
  return {
    searches: searches.length, failed, empty, unavailable, partial, visibleHits, repeatedHits: visibleHits - works.size,
    candidates: works.size, leads,
    incomplete: truncated || !searches.length || !!(failed || unavailable || partial) || works.size > leads.length ||
      screening.some(row => row.status === 'notRun' || row.status === 'unavailable'),
    omitted: works.size - leads.length,
    next: leads.length
      ? 'Leads only. Hit is 1-based across the Links lists of that receipt. Read the original methods and findings. Planned angles indicate search intent, not stance. Overlap is not corroboration.'
      : 'No ranked leads. Check permitted local originals, synonyms and cited or citing papers. A missing result is not evidence of absence.',
  }
}
