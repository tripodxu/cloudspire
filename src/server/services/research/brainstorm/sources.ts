import { createHash } from 'node:crypto'
import type { Coverage, Gap, GitHubAnchor } from './contracts.js'
import { createResearchRun } from '../../../../services/research/run.js'
import {
  evidenceRefSchema, researchIdSchema, researchPageSchema, resolveResearchSelection,
  type EvidenceRef, type EvidenceResolution, type ResearchPage, type ResearchSelection, type ResearchSource,
} from '../../../../shared/research.js'
import { isSectionHeading, type NotationSpan } from '../library/pdfLayout.js'
import type { ReadPaperUnit } from '../library/source.js'

type Kind = 'paper' | 'github'
type Pick = { id: string; revision: string; sourceId: string; sourceRevision?: string }
export type SourceSelection = {
  papers?: { revision: string; expectedPicks: Pick[] }
  github?: { revision: string; epoch: string; sourceIds: string[] }
  online: boolean
}
export type SourceContext = {
  sessionId: string
  projectKey: string
  principal: string
  selection: ResearchSelection
  chosen: SourceSelection
  signal: AbortSignal
  current: () => boolean
  onRevalidation?: () => void
}

export type SourceGrant = {
  sessionId: string
  projectKey: string
  principal: string
  revision: string
  signal: AbortSignal
  scopeId: string
  grantId?: string
} & (
  | {
    kind: 'paper'
    expectedPicks: readonly Pick[]
    /** Optional 04 reading metadata, never part of its strict withSource picks. */
    editions?: readonly { id: string; workId: string; revision: string; title?: string }[]
  }
  | {
    kind: 'github'
    epoch: string
    account: string
    subscriptions: readonly {
      sourceId: string; generation: number; visibility: 'public' | 'private'; label?: string; repositoryId?: string; signal?: AbortSignal
    }[]
  }
)

type Access<K extends Kind = Kind> = {
  scopeId: string
  sourceIds: readonly string[]
  source: Required<ResearchSource> & { kind: K; readUnit: ReadPaperUnit }
  overview?(signal: AbortSignal, matches?: readonly EvidenceRef[]): Promise<ResearchPage>
  locate?(ref: EvidenceRef, signal: AbortSignal): Promise<GitHubAnchor>
}

// Only the authenticated session host supplies these bindings. grant() is a local
// snapshot of its revocable selection, never a private listing or a model consent.
export type SourcePorts = {
  grant?: (kind: Kind, sessionId: string) => SourceGrant | undefined
  paperHost?: {
    withSource<T>(
      input: { sessionId: string; revision: string; expectedPicks: readonly Pick[]; signal: AbortSignal },
      use: (access: Access<'paper'>) => Promise<T>,
    ): Promise<T>
  }
  githubHost?: {
    withSource<T>(
      input: { sessionId: string; revision: string; epoch: string },
      ids: readonly string[], signal: AbortSignal,
      use: (access: Access<'github'>, lifetime: AbortSignal) => Promise<T>,
    ): Promise<T>
  }
}

export type { Coverage, Gap } from './contracts.js'
type SearchResult = { hits: { ref: EvidenceRef; quote: string; overview?: true }[]; coverage: Coverage }
export type SourceReaders = {
  signal: AbortSignal
  /** Verified, quote-relative offsets for the lifetime of this run only. */
  uncertainNotation?: ReadonlyMap<string, readonly NotationSpan[]>
  search(kind: Kind, queries: string[], includeOverview?: boolean): Promise<SearchResult>
  resolve(ref: EvidenceRef): Promise<EvidenceResolution>
  original(ref: EvidenceRef): Promise<string | null>
  githubAnchor?(ref: EvidenceRef): Promise<GitHubAnchor | undefined>
  privateIds: readonly string[]
  describe(ref: EvidenceRef): { title: string; upstream: string }
  /** Private verification attempts (borrow/search/read), not a remote billing counter. */
  networkRequests(): number
}

function deny(): never {
  throw new Error('Source authorization changed')
}

function pickKey(pick: Pick) {
  return [pick.id, pick.revision, pick.sourceId, pick.sourceRevision]
}

function checkIds(ids: readonly string[]) {
  if (ids.length > 64) throw new RangeError('Select at most 64 sources')
  if (new Set(ids).size !== ids.length || ids.some(id => !researchIdSchema.safeParse(id).success)) deny()
}

function snapshot(ports: SourcePorts, context: SourceContext) {
  const { sessionId, projectKey, principal, chosen } = context
  const selection = resolveResearchSelection(context.selection)
  if (!selection.brainstorm || context.signal.aborted) deny()
  const picks = chosen.papers?.expectedPicks.map(pick => ({ ...pick })) ?? []
  const ids = [...(chosen.github?.sourceIds ?? [])]
  checkIds(picks.map(pick => pick.sourceId))
  checkIds(ids)

  function proof(kind: Kind, revision: string) {
    let grant: SourceGrant | undefined
    try { grant = ports.grant?.(kind, sessionId) } catch { deny() }
    if (!sessionId || !projectKey || !principal || !revision || grant?.kind !== kind ||
      grant.sessionId !== sessionId || grant.projectKey !== projectKey || grant.principal !== principal ||
      grant.revision !== revision || !researchIdSchema.safeParse(grant.scopeId).success ||
      !grant.signal || grant.signal.aborted) deny()
    return grant
  }

  // Check BOTH owners before the first borrow, which itself may contact GitHub.
  let paper: (SourceGrant & { kind: 'paper' }) | undefined
  if (picks.length && ports.paperHost) {
    if (!selection.papers) deny()
    const grant = proof('paper', chosen.papers!.revision)
    if (grant.kind !== 'paper' || JSON.stringify(grant.expectedPicks.map(pickKey)) !== JSON.stringify(picks.map(pickKey))) deny()
    paper = grant
  }
  let github: (SourceGrant & { kind: 'github' }) | undefined
  const privateIds: string[] = []
  const versions: [string, number, string, string?][] = []
  if (ids.length && ports.githubHost) {
    if (!selection.github) deny()
    const grant = proof('github', chosen.github!.revision)
    if (grant.kind !== 'github' || !grant.epoch || grant.epoch !== chosen.github!.epoch || !grant.account) deny()
    const subscriptions = new Map(grant.subscriptions.map(row => [row.sourceId, row]))
    if (subscriptions.size !== grant.subscriptions.length) deny()
    for (const id of ids) {
      const row = subscriptions.get(id)
      if (!row || row.signal?.aborted || !Number.isSafeInteger(row.generation) || row.generation < 0 ||
        (row.visibility !== 'private' && row.visibility !== 'public')) deny()
      versions.push([id, row.generation, row.visibility, row.repositoryId])
      if (row.visibility === 'private') privateIds.push(id)
    }
    github = grant
  }
  const online = chosen.online === true
  const subscribed = online ? ids : ids.filter(id => !privateIds.includes(id))
  const material = [
    sessionId, projectKey, principal, online, picks.map(pickKey), ids,
    paper && [paper.scopeId, paper.editions?.map(e => [e.id, e.workId, e.revision])],
    github && [github.scopeId, github.account, versions],
  ]
  return { selection, paper, github, picks, subscribed, privateIds: Object.freeze(privateIds), online, material }
}

function fingerprint(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

function activeFingerprint({ paper, github, material }: ReturnType<typeof snapshot>): string {
  return fingerprint([material, paper?.revision, paper?.grantId, github?.revision, github?.grantId, github?.epoch])
}

/** Bind GET/resume to the same host, selected revisions, account and subscription generations. */
export function sourceFingerprint(ports: SourcePorts, context: SourceContext): string {
  return activeFingerprint(snapshot(ports, context))
}

/** Compare a new explicit grant after restart, never authorize a read from this digest alone. */
export function materialFingerprint(ports: SourcePorts, context: SourceContext): string {
  return fingerprint(snapshot(ports, context).material)
}

function bind<K extends Kind>(access: Access<K>, grant: SourceGrant, ids: string[]): Access<K> {
  if (access.source.kind !== grant.kind || !researchIdSchema.safeParse(access.scopeId).success ||
    access.scopeId !== grant.scopeId ||
    access.sourceIds.length !== ids.length || ids.some((id, index) => access.sourceIds[index] !== id)) deny()
  // Keep our checked IDs, never a mutable alias returned by the host.
  return { scopeId: access.scopeId, sourceIds: ids, source: access.source, locate: access.locate, overview: access.overview }
}

function searchTerm(query: string, sourceIds: readonly string[]) {
  return { query, sourceIds, cursor: undefined as string | undefined, cursors: new Set<string>(), refs: [] as EvidenceRef[] }
}

// Preserve each original anchor and its order within a source. A repeated
// page heading has a different digest on each page and cannot be discarded.
function interleaveSources(refs: EvidenceRef[]) {
  const positions = new Map<string, number>()
  const rounds: EvidenceRef[][] = []
  for (const ref of refs) {
    const round = positions.get(ref.sourceId) ?? 0
    const row = rounds[round] ??= []
    row.push(ref)
    positions.set(ref.sourceId, round + 1)
  }
  return rounds.flat()
}

export async function withSources<T>(
  ports: SourcePorts,
  context: SourceContext,
  use: (readers: SourceReaders) => Promise<T>,
): Promise<T> {
  if (!context.current()) deny()
  const initial = snapshot(ports, context)
  const digest = activeFingerprint(initial)
  const { paper, github, picks, subscribed, privateIds, selection, online } = initial
  const closed = new AbortController()
  const base = AbortSignal.any([context.signal, closed.signal, ...[paper, github].flatMap(g => g ? [g.signal] : [])])
  let requests = 0
  let workflowError: { cause: unknown } | undefined
  function check(signal: AbortSignal) {
    try {
      if (!signal.aborted && context.current() && sourceFingerprint(ports, context) === digest) return
    } catch { /* A missing owner proof cancels every reader, including in-flight operations. */ }
    closed.abort()
    deny()
  }
  const privateView = privateIds.length > 0 && online
  function admit(signal: AbortSignal) {
    check(signal)
    if (privateView) {
      requests++
      context.onRevalidation?.()
      check(signal)
    }
  }

  async function run(access: Partial<Record<Kind, Access>>, lifetime: AbortSignal) {
    const consumer = new AbortController()
    const signal = AbortSignal.any([lifetime, consumer.signal])
    check(signal)
    const gaps: Record<Kind, Gap[]> = { paper: [], github: [] }
    if (paper && picks.some(pick => !pick.sourceRevision)) gaps.paper.push('metadata')
    if (!online && privateIds.length) gaps.github.push('offline')

    // No model or injection budget is granted here. Each owner verifies evidence
    // in its own namespace, even if both callbacks happen to return the same ID.
    function reader(bound: Access, capture?: (text: string) => void, notation?: NotationSpan[]) {
      const kind = bound.source.kind
      async function read<R>(operation: () => Promise<R>) {
        if (kind === 'github') admit(signal)
        else check(signal)
        try {
          const result = await operation()
          check(signal)
          return result
        } catch (error) {
          // A failed private view cannot fall back to a previously read body.
          if (kind === 'github' && privateView) closed.abort()
          throw error
        }
      }
      const source: Required<ResearchSource> = {
        search: (input, abort) => read(() => bound.source.search(input, abort)),
        readUnit: async (key, abort) => {
          const unit = await read(() => notation ? bound.source.readUnit(key, abort, notation) : bound.source.readUnit(key, abort))
          if (unit) capture?.(unit.text)
          return unit
        },
      }
      return createResearchRun({ scopeId: bound.scopeId, selection, signal, sources: { [kind]: source } })
    }
    const runs = {
      paper: access.paper && reader(access.paper),
      github: access.github && reader(access.github),
    }
    const uncertainNotation = new Map<string, NotationSpan[]>()
    async function resolve(ref: EvidenceRef, capture?: (text: string) => void, forModel = false): Promise<EvidenceResolution> {
      if (signal.aborted) return { status: 'cancelled' }
      check(signal)
      if (!evidenceRefSchema.safeParse(ref).success || (ref.kind !== 'paper' && ref.kind !== 'github')) return { status: 'unavailable' }
      const bound = access[ref.kind]
      if (!bound?.sourceIds.includes(ref.sourceId)) return { status: 'unavailable' }
      const notation = forModel && ref.kind === 'paper' ? [] as NotationSpan[] : undefined
      const owner = capture || notation ? reader(bound, capture, notation) : runs[ref.kind]!
      const result = await owner.resolve('brainstorm', ref)
      check(signal)
      if (result.status === 'verified' && result.ref.kind === 'paper' &&
        !picks.some(pick => pick.sourceId === result.ref.sourceId && pick.sourceRevision === result.ref.revision)) return { status: 'stale' }
      if (notation?.length && result.status === 'verified') {
        const { start, end, digest } = result.ref
        const spans = notation.filter(s => s.start < end && s.end > start).map(s => ({
          start: Math.max(start, s.start) - start, end: Math.min(end, s.end) - start,
        }))
        if (spans.length) uncertainNotation.set(digest, spans)
      }
      return result
    }

    const readers: SourceReaders = {
      signal, privateIds, uncertainNotation, networkRequests: () => requests,
      describe(ref) {
        check(signal)
        if (ref.kind === 'paper') {
          const pick = picks.find(p => p.sourceId === ref.sourceId && p.sourceRevision === ref.revision)
          if (!pick) deny()
          const edition = paper?.editions?.find(e => e.id === pick.id && e.revision === pick.revision)
          return {
            title: [edition?.title, pick.id, pick.revision].filter(Boolean).join(' · '),
            upstream: 'paper.' + (edition?.workId ?? pick.id),
          }
        }
        const row = github?.subscriptions.find(s => s.sourceId === ref.sourceId)
        if (ref.kind !== 'github' || !row || !subscribed.includes(ref.sourceId)) deny()
        return { title: row.label || ref.sourceId, upstream: 'github.' + (row.repositoryId ?? ref.sourceId) }
      },
      resolve: ref => resolve(ref),
      async original(ref) {
        let body: string | null = null
        const result = await resolve(ref, text => { body = text })
        return result.status === 'verified' && !signal.aborted ? body : null
      },
      async githubAnchor(ref) {
        check(signal)
        const owner = access.github
        if (!owner?.locate || ref.kind !== 'github' || ref.scopeId !== owner.scopeId ||
          !owner.sourceIds.includes(ref.sourceId)) return
        admit(signal)
        const anchor = await owner.locate(ref, signal)
        check(signal)
        return anchor
      },
      async search(kind, queries, includeOverview) {
        check(signal)
        const owner = runs[kind]
        const bound = access[kind]
        const missing = new Set(gaps[kind])
        const hits: SearchResult['hits'] = []
        let pages = 0
        if (!owner || !bound?.sourceIds.length) {
          if (!missing.size) missing.add('unavailable')
        } else {
          // Reserve one page and part of the existing 24 verifications. Literal
          // matches stay first. Keep the automatic packet small enough for review.
          const overview = includeOverview && (kind === 'paper' || !privateView) ? bound.overview : undefined
          const pageLimit = overview ? 11 : 12
          const checkLimit = overview ? 12 : 24
          const first = [...new Set(queries.map(query => query.trim()).filter(Boolean))]
            .map(query => searchTerm(query, bound.sourceIds))
          const supplements: typeof first = []
          const pending: typeof first = []
          const sampleSources = bound.sourceIds.length > 1 && !(kind === 'github' && privateView)
          const seen = new Set<string>()
          while ((first.length || supplements.length || pending.length) && seen.size < checkLimit && (!overview || hits.length < 8)) {
            const initial = first.shift()
            const term = initial ?? supplements.shift() ?? pending.shift()!
            const before = seen.size
            if (!term.refs.length) {
              if (pages >= pageLimit) {
                missing.add('limit')
                continue // Other terms may still have anchors from pages already fetched.
              }
              pages++
              const result = await owner.search('brainstorm', kind, {
                query: term.query, sourceIds: [...term.sourceIds], limit: 8, cursor: term.cursor,
              })
              check(signal)
              if (result.status !== 'ok') {
                missing.add('unavailable')
                break
              }
              const { refs, incomplete, nextCursor } = result.page
              if (incomplete) missing.add('incomplete')
              // Both owners page in selection order. A full page from an early
              // source can hide all later matches. Probe that suffix once with
              // its own cursor, never rebind the original. A private GitHub
              // view revalidates the entire grant per call, so only interleave
              // its existing pages without making extra requests.
              if (sampleSources && !term.cursor && nextCursor && refs.length && term.sourceIds.length > 1) {
                const next = term.sourceIds.indexOf(refs.at(-1)!.sourceId) + 1
                if (next < term.sourceIds.length) supplements.push(searchTerm(term.query, term.sourceIds.slice(next)))
              }
              term.refs = term.sourceIds.length > 1 ? interleaveSources(refs) : refs
              term.cursor = nextCursor
              if (nextCursor && term.cursors.has(nextCursor)) {
                missing.add('incomplete')
                term.cursor = undefined
              } else if (nextCursor) term.cursors.add(nextCursor)
            }
            while (term.refs.length) {
              const ref = term.refs.shift()!
              if (seen.has(ref.digest)) continue
              seen.add(ref.digest)
              const resolved = await resolve(ref, undefined, true)
              if (resolved.status === 'verified') {
                if (!overview || kind !== 'paper' || !isSectionHeading(resolved.quote)) hits.push({ ref: resolved.ref, quote: resolved.quote })
              } else missing.add(resolved.status === 'stale' ? 'stale' : 'unavailable')
              break
            }
            // An empty or duplicate-only first page still needs its first
            // verification opportunity before extra probes spend the page budget.
            if (sampleSources && initial && term.cursor && seen.size === before) first.push(term)
            else if (term.refs.length || term.cursor) pending.push(term)
          }
          if (first.length || supplements.length ||
              pending.some(term => !term.refs.length || term.cursor || term.refs.some(ref => !seen.has(ref.digest)))) {
            missing.add('limit')
          }
          if (overview && !missing.has('unavailable') && !missing.has('stale')) {
            check(signal)
            const page = researchPageSchema.parse(kind === 'paper' && hits.length
              ? await overview(signal, hits.map(hit => hit.ref))
              : await overview(signal))
            check(signal)
            pages++
            if (page.incomplete) missing.add('incomplete')
            for (const ref of kind === 'github' ? interleaveSources(page.refs) : page.refs) {
              if (ref.kind !== kind || ref.scopeId !== bound.scopeId || !bound.sourceIds.includes(ref.sourceId)) deny()
              if (seen.has(ref.digest) || hits.some(hit => hit.ref.sourceId === ref.sourceId && hit.ref.unitId === ref.unitId)) continue
              if (hits.length >= 10 || seen.size >= 24) {
                missing.add('limit')
                break
              }
              seen.add(ref.digest)
              const result = await resolve(ref, undefined, true)
              if (result.status === 'verified') hits.push({ ref: result.ref, quote: result.quote, overview: true })
              else missing.add(result.status === 'stale' ? 'stale' : 'unavailable')
            }
          }
          if (!hits.length && !missing.size) missing.add(pages ? 'no-match' : 'unavailable')
        }
        check(signal)
        return { hits, coverage: { kind, pages, verified: hits.length, gaps: [...missing] } }
      },
    }
    try {
      const result = await use(readers)
      check(signal)
      return result
    } catch (cause) {
      workflowError = { cause }
      throw cause
    } finally {
      consumer.abort()
    }
  }

  async function borrowGithub(bound?: Access<'paper'>) {
    check(base)
    if (!github || !subscribed.length) return run({ paper: bound }, base)
    admit(base)
    return ports.githubHost!.withSource({
      sessionId: context.sessionId, revision: github.revision, epoch: github.epoch,
    }, [...subscribed], base, async (access, lifetime) => {
      return run({ paper: bound, github: bind(access, github, subscribed) }, AbortSignal.any([base, lifetime]))
    })
  }

  try {
    const result = paper ? await ports.paperHost!.withSource({
      sessionId: context.sessionId, revision: paper.revision,
      expectedPicks: picks.map(pick => ({ ...pick })), signal: base,
    }, async access => {
      const ids = picks.filter(pick => pick.sourceRevision).map(pick => pick.sourceId)
      return borrowGithub(bind(access, paper, ids))
    }) : await borrowGithub()
    check(base)
    return result
  } catch (error) {
    // Preserve workflow failures. A rejected borrow may contain host-private diagnostics.
    if (workflowError && error === workflowError.cause) throw error
    deny()
  } finally {
    closed.abort()
  }
}
