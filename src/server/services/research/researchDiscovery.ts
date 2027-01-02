import { setTimeout as delay } from 'node:timers/promises'
import {
  citationDoi, publicPaperUrl, publicRepositoryUrl, researchIndex,
  type IndexedPaper, type IndexSearch, type ResearchIndex,
} from '../../../shared/researchIndex.js'
import {
  currentResearchRequest, readResearchIndex, stripResearchGuidance, withResearchIndex,
} from '../../../shared/researchRequest.js'
import { allowsCitationTrail, researchTopics } from '../../../shared/researchTopics.js'
import type { CitationSeed, CitationResult } from './library/citationTrail.js'
import type { Discovery } from './library/discover.js'
import { candidateGroups } from './library/discoveryIdentity.js'
import type { RepositoryDiscovery } from './github/discover.js'
import { discoveryWindow } from './discoveryWindow.js'

export type DiscoveryPorts = {
  grant(sessionId: string, module: 'papers' | 'github', signal: AbortSignal): Promise<AbortSignal>
  papers(term: string, signal: AbortSignal, followUp?: Discovery['followUp']): Promise<Discovery>
  citations?(seed: CitationSeed, term: string, signal: AbortSignal): Promise<CitationResult>
  repositories(term: string, signal: AbortSignal): Promise<RepositoryDiscovery>
  wait(ms: number, signal: AbortSignal): Promise<void>
  now?: () => number
}

type Literature = { searches: IndexSearch[]; rows: IndexedPaper[]; seed?: CitationSeed; trail?: ResearchIndex['trail'] }
const literatureWindow = discoveryWindow<Literature>()
const citationWindow = discoveryWindow<CitationResult>()
const repositoryWindow = discoveryWindow<{ search: IndexSearch; items: ResearchIndex['repositories'] }>()

const live: DiscoveryPorts = {
  async grant(sessionId, module, signal) {
    const { requireResearchModule, researchSelection } = await import('./selection.js')
    // A fresh chat can be admitted while the renderer is still acquiring
    // the three project leases. Wait only for initial selection, never retry
    // a refused grant and never create one here.
    for (let n = 0; n < 15 && !researchSelection(sessionId)[module]; n++) {
      await delay(100, undefined, { signal })
    }
    signal.throwIfAborted()
    return requireResearchModule(sessionId, module)
  },
  async papers(term, signal, followUp) {
    const { discoverPapers } = await import('./library/discover.js')
    return discoverPapers(term, signal, { timeoutMs: 3400, followUp })
  },
  async citations(seed, term, signal) {
    const { discoverCitations } = await import('./library/citationTrail.js')
    return discoverCitations(seed, term, signal)
  },
  async repositories(term, signal) {
    const { discoverRepositories } = await import('./github/discover.js')
    return discoverRepositories(term, signal)
  },
  wait: (ms, signal) => delay(ms, undefined, { signal }),
}

function state(query: string, result: Discovery | RepositoryDiscovery, accepted: boolean): IndexSearch {
  const status = result.status === 'ok' && !accepted ? 'unavailable' : result.status
  return { query, status, ...(result.retryAt && { retryAt: result.retryAt }) }
}

function brief(value: string | undefined, length: number) {
  if (!value || /[<>\p{C}]/u.test(value)) return
  return value.length <= length ? value : value.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

function works(candidates: Discovery['items'], index: number) {
  const result: IndexedPaper[] = []
  for (const candidate of candidates) {
    const { source, title, year, doi, arxiv } = candidate
    const row = researchIndex.shape.papers.element.safeParse({
      title, doi, arxiv, source, year, abstract: brief(candidate.abstract, 420), matches: [index],
    })
    if (row.success && publicPaperUrl(row.data) === candidate.url) result.push(row.data)
  }
  return result
}

// Pool the two perspectives without treating repeated hits, preprint
// versions or a journal DOI resolved from arXiv as additional evidence.
function mergePapers(lists: IndexedPaper[][]) {
  const ordered: IndexedPaper[] = []
  for (let rank = 0; lists.some(list => rank < list.length); rank++) {
    for (const list of lists) {
      const row = list[rank]
      if (row) ordered.push(row)
    }
  }
  return candidateGroups(ordered).groups.slice(0, 5).map(group => ({
    ...group[0]!, matches: [...new Set(group.flatMap(row => row.matches))].sort(),
  }))
}

async function lookup<T>(signal: AbortSignal, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const interrupted = Promise.withResolvers<never>()
  const stop = () => interrupted.reject(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  try { return await Promise.race([action(signal), interrupted.promise]) }
  finally { signal.removeEventListener('abort', stop) }
}

export async function prepareDiscovery(
  sessionId: string, content: string, turn: AbortSignal, scope: DiscoveryPorts | 'topics' | 'citations' = 'topics',
) {
  if (turn.aborted || !currentResearchRequest(content) || readResearchIndex(content)) return content
  const question = stripResearchGuidance(content).content
  const topics = researchTopics(question)
  const outcome = topics.status === 'ready' ? 'excluded' : topics.status
  const index: ResearchIndex = {
    searches: [{ status: outcome }], papers: [], github: { status: outcome }, repositories: [],
  }
  if (topics.status !== 'ready') return withResearchIndex(content, index)
  const timeout = AbortSignal.timeout(8500)
  const deadline = AbortSignal.any([turn, timeout])
  // Bind both angles to the same adapters that identified the shared read.
  const ports = typeof scope === 'string' ? live : scope
  const { papers: findPapers, repositories: findRepositories, wait } = ports
  const findCitations = scope === 'topics' ? undefined : ports.citations
  const now = ports.now?.bind(ports) ?? Date.now
  const lifetime = { turn, deadline, timeout, now }
  const bind = (module: 'papers' | 'github') =>
    lookup(deadline, signal => ports.grant(sessionId, module, signal)).catch(() => undefined)

  async function papers(term: string, followUp?: string) {
    const grant = await bind('papers')
    if (!grant || grant.aborted) return
    const key = { ports, adapter: findPapers, wait, plan: JSON.stringify([sessionId, term, followUp]) }
    const result = await literatureWindow(grant, key, lifetime, signal => collectPapers(term, followUp, signal))
    if (!result) return
    const { seed } = result
    if (!seed || !findCitations || grant.aborted || deadline.aborted || !allowsCitationTrail(question)) {
      return { ...result, grant }
    }
    // A restricted reader can reuse keyword results but never inherit this
    // lookup. Its single request shares the two-angle deadline and lease.
    const citationKey = { ports, adapter: findCitations, plan: JSON.stringify([sessionId, term, seed]) }
    const extra = await citationWindow(grant, citationKey, lifetime, async signal => {
      const started = now()
      const bound = AbortSignal.any([signal, AbortSignal.timeout(1600)])
      const value = await lookup(bound, active => findCitations.call(ports, seed, term, active))
        .catch((): CitationResult => ({ status: 'network', items: [] }))
      return { value, until: value.status === 'ok' ? started + 1000 : undefined }
    })
    if (!extra) return { ...result, grant }
    const trail = { seed: seed.doi, status: extra.status, ...(extra.retryAt && { retryAt: extra.retryAt }) }
    const rows = [...result.rows, ...extra.items]
    if (!researchIndex.safeParse({ ...index, searches: result.searches, papers: rows, trail }).success) {
      return { ...result, grant, trail: { seed: seed.doi, status: 'unavailable' as const } }
    }
    return { ...result, grant, rows, trail }
  }

  async function collectPapers(term: string, followUp: string | undefined, signal: AbortSignal) {
    const batches: IndexedPaper[][] = []
    const searches: IndexSearch[] = []
    let route: Discovery['followUp']
    let complete = true
    let until = 0
    for (const query of [term, followUp]) {
      if (!query || searches.some(item => item.query === query)) break
      if (searches.length && !['ok', 'empty'].includes(searches[0]!.status)) break
      // Waiting is part of the same bounded search. If the turn budget
      // expires here, keep prior hits and explicitly mark the missing angle.
      let started = 0
      const result = await lookup<Discovery>(signal, async active => {
        const waitMs = searches.length ? route?.waitMs ?? 1050 : 0
        if (waitMs > 0) await wait.call(ports, waitMs, active)
        active.throwIfAborted()
        started = now()
        return findPapers.call(ports, query, active, route)
      }).catch((): Discovery => ({ status: 'network', items: [] }))
      route = result.followUp
      const rows = result.status === 'ok' ? works(result.items, searches.length) : []
      // Never carry a failure-driven fallback route or partial response into
      // a new turn. Reuse ends at the last index's minimum request interval.
      if (route || result.retryAt !== undefined || rows.length !== result.items.length) complete = false
      until = started + (rows[0]?.source === 'arxiv' ? 3000 : 1000)
      searches.push(state(query, result, rows.length > 0))
      batches.push(rows)
    }
    const rows = mergePapers(batches)
    searches.forEach((search, i) => {
      if (search.status === 'ok' && !rows.some(row => row.matches.includes(i))) search.status = 'unavailable'
    })
    if (!searches.every(search => search.status === 'ok')) complete = false
    // Both complete, direct Crossref responses must independently identify
    // just the same work. Never use a prompt, library entry or replay as seed.
    const first = rows[0]
    const seed = complete && first?.doi && citationDoi(first.doi) && rows.length === 1 && batches.length === 2 &&
      batches.every(batch => batch.length === 1 && batch[0]!.source === 'crossref' && batch[0]!.doi === first.doi)
      ? { doi: first.doi, title: first.title } : undefined
    return { value: { searches, rows, seed }, until: complete ? until : undefined }
  }

  async function repositories(query: string) {
    const grant = await bind('github')
    if (!grant || grant.aborted) return
    const key = { ports, adapter: findRepositories, plan: JSON.stringify([sessionId, query]) }
    const result = await repositoryWindow(grant, key, lifetime, signal => collectRepositories(query, signal))
    if (result) return { ...result, grant }
  }

  async function collectRepositories(query: string, signal: AbortSignal) {
    const started = now()
    const result = await lookup<RepositoryDiscovery>(signal, active => findRepositories.call(ports, query, active))
      .catch((): RepositoryDiscovery => ({ status: 'network', items: [] }))
    const items = result.items.flatMap(({ name, language, license, description, url }) => {
      const row = researchIndex.shape.repositories.element.safeParse({ name, language, license, description: brief(description, 240) })
      return row.success && publicRepositoryUrl(row.data) === url ? [row.data] : []
    }).slice(0, 5)
    const search = state(query, result, !!items.length)
    const complete = search.status === 'ok' && result.retryAt === undefined && items.length === result.items.length
    return { value: { items, search }, until: complete ? started + 6000 : undefined }
  }

  const [literature, github] = await Promise.all([
    topics.paper ? papers(topics.paper, topics.followUp) : undefined,
    topics.repository ? repositories(topics.repository) : undefined,
  ])
  if (turn.aborted) return content
  if (literature?.searches.length && !literature.grant.aborted) {
    index.searches = literature.searches
    index.papers = literature.rows
    if (literature.trail) index.trail = literature.trail
  } else if (topics.paper) index.searches = [{ status: 'unavailable' }]
  if (github && !github.grant.aborted) {
    index.github = github.search
    index.repositories = github.items
  } else if (topics.repository) index.github = { status: 'unavailable' }
  return withResearchIndex(content, index)
}
