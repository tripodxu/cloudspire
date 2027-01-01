import { z } from 'zod/v4'
import { ApiError } from '@/api/client'
import {
  libraryError, pickOf, requestId, titleOf,
  type Detail, type ImportResult, type Job as PaperJob, type LibraryApi, type SourceSelection,
} from '@/components/research/library/libraryApi'
import { acquireLibrary, type LibraryLease } from '@/components/research/library/libraryLease'
import type { TranslationKey } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { resourcePath, type ResearchResourceSelection } from '@/lib/desktopHost/researchResources'
import { GitHubClient, messageFor, type Job, type Subscription } from '@/pages/research/github/client'
import { normalizeArxiv, normalizeDoi } from '../../../../../src/server/services/research/library/bibliography'
import { researchIdSchema } from '../../../../../src/shared/research'
import { readPaperEvidence } from './paperReading'
import { readPaperFigures } from './paperFigureEvidence'
import { readRepositoryEvidence } from './repositoryReading'

export class AssistantSourceError extends Error {
  constructor(readonly key: TranslationKey) {
    super(key)
    this.name = 'AssistantSourceError'
  }
}

// An import or a targeted sync may outlive its POST. Never consume a poll for
// another job, or keep a tab's access open indefinitely after a stalled reply.
async function finishJob<T extends PaperJob | Job>(initial: T, signal: AbortSignal, poll: (id: string) => Promise<T>) {
  const id = researchIdSchema.parse(initial.id)
  const end = Date.now() + 180_000
  let job = initial
  while (job.status === 'running') {
    signal.throwIfAborted()
    if (Date.now() >= end) throw new ApiError(503, null)
    await new Promise<void>(resolve => {
      const timer = window.setTimeout(done, 250)
      function done() {
        window.clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      signal.addEventListener('abort', done, { once: true })
    })
    signal.throwIfAborted()
    job = await poll(id)
    if (job.id !== id) throw new ApiError(409, null)
  }
  return job
}

type LocalPaper = { path: string; resource?: ResearchResourceSelection }
export type AssistantPaperInput = LocalPaper | { identifier: string }

// The upload dialog only displays outcomes. Automatic selection additionally
// needs the server's edition revision and exact attachment identity.
const receipt = z.object({
  id: researchIdSchema, revision: researchIdSchema, sourceId: researchIdSchema.optional(),
  outcome: z.enum(['created', 'updated', 'unchanged', 'conflict']),
})

async function readPdf({ path, resource }: LocalPaper, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!/\.pdf$/i.test(path)) throw new AssistantSourceError('research.library.ingest.unsupported')
  const { files } = getDesktopHost()
  if (resource && resourcePath(resource.directory, resource.name) !== path) {
    throw new AssistantSourceError('research.assistant.pathError')
  }
  const file = resource
    ? await files.readResearchPaper?.(resource.directory, resource.name, resource.version)
    : await files.readResearchFile(path)
  if (resource && !file) {
    signal.throwIfAborted()
    throw new AssistantSourceError('research.brainstorm.changed')
  }
  signal.throwIfAborted()
  if (!file?.data || file.name !== path.split(/[\\/]/).at(-1)) throw new AssistantSourceError('research.assistant.pathError')
  const raw = atob(file.data)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  signal.throwIfAborted()
  return { file, digest: Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('') }
}

async function importOne(api: LibraryApi, input: AssistantPaperInput) {
  let digest: string | undefined
  let result: ImportResult
  if ('path' in input) {
    const original = await readPdf(input, api.signal)
    const { file } = original
    digest = original.digest
    result = await api.post<ImportResult>('import', {
      requestId: requestId(), pdf: { storage: 'managed', name: file.name, data: file.data },
    })
  } else {
    const identifier = normalizeDoi(input.identifier) ?? normalizeArxiv(input.identifier)
    if (!identifier) throw new ApiError(400, null)
    result = await api.post<ImportResult>('import', { requestId: requestId(), format: 'identifier', input: identifier })
  }
  let items: PaperJob['results'][number]['items']
  if ('items' in result) items = result.items
  else {
    const job = await finishJob(result, api.signal, id => api.get<PaperJob>('jobs/' + id))
    const row = job.results[0]
    if (job.status !== 'completed' || job.total !== 1 || job.results.length !== 1 || row?.index !== 0) {
      throw new AssistantSourceError('research.library.ingest.stopped')
    }
    if (row.error === 'AMBIGUOUS_EDITION') throw new AssistantSourceError('research.library.ambiguous')
    if (row.error === 'TOO_LARGE') throw new ApiError(413, null)
    if (row.error) throw new ApiError(400, null)
    items = row.items
  }
  if (items?.length !== 1) throw new ApiError(503, null)
  const item = receipt.parse(items[0])
  if (item.outcome === 'conflict') throw new AssistantSourceError('research.library.ambiguous')
  if (!!digest !== !!item.sourceId) throw new ApiError(409, null)
  return { ...item, digest }
}

async function choosePapers(api: LibraryApi, inputs: AssistantPaperInput[]) {
  const editions = new Map<string, { revision: string; files: Map<string, string> }>()
  const originals = new Map<string, { input: LocalPaper, digest: string }>()
  for (const input of inputs) {
    api.signal.throwIfAborted()
    const item = await importOne(api, input)
    if ('path' in input && item.digest) originals.set(input.path, { input, digest: item.digest })
    const files = editions.get(item.id)?.files ?? new Map<string, string>()
    if (item.sourceId && item.digest) files.set(item.sourceId, item.digest)
    editions.set(item.id, { revision: item.revision, files })
  }
  const picks: SourceSelection[] = []
  const titles: string[] = []
  const versions: (string | undefined)[] = []
  let readable = 0
  for (const [id, { revision, files }] of editions) {
    const paper = await api.get<Detail>(id)
    if (paper.id !== id || paper.revision !== revision) throw new ApiError(409, null)
    const before = picks.length
    for (const [sourceId, digest] of files) {
      const file = paper.attachments.find(a => a.sourceId === sourceId)
      if (!file || file.revoked || file.storage !== 'managed' || file.fingerprint !== digest) throw new ApiError(409, null)
      if (file.count > 0 && (file.quality === 'text' || file.quality === 'partial')) {
        picks.push(pickOf(paper, file))
        titles.push(paper.citation.title || file.name)
        versions.push(digest)
        readable++
      }
    }
    // An identifier never expands to a pre-existing PDF in the same record.
    if (picks.length === before) {
      picks.push(pickOf(paper))
      titles.push(titleOf(paper))
      versions.push(undefined)
    }
  }
  const chosen = await api.choose(picks)
  if (chosen.picks.length !== picks.length || chosen.picks.some((actual, i) => {
    const want = picks[i]!
    return want.id !== actual.id || want.revision !== actual.revision ||
      want.sourceId !== actual.sourceId || want.sourceRevision !== actual.sourceRevision
  })) throw new ApiError(409, null)
  // A managed copy can remain valid when the originally selected file is
  // replaced. Recheck that file locally without re-importing it or its path.
  async function verifyOriginals() {
    for (const { input, digest } of originals.values()) {
      const current = await readPdf(input, api.signal)
      if (current.digest !== digest) throw new AssistantSourceError('research.brainstorm.changed')
    }
  }
  return { picks, titles, readable, versions, verifyOriginals }
}

// A library selection is a request for these exact editions, not a new import
// or permission to pick another attachment from the same citation.
async function selectedPapers(api: LibraryApi, picks: SourceSelection[]) {
  const titles: string[] = []
  const versions: (string | undefined)[] = []
  let readable = 0
  const verifyOriginals = async () => {
    await api.post('review', { expectedPicks: picks })
    api.signal.throwIfAborted()
  }
  await verifyOriginals()
  for (const pick of picks) {
    const paper = await api.get<Detail>(researchIdSchema.parse(pick.id))
    if (paper.id !== pick.id || paper.revision !== pick.revision) throw new ApiError(409, null)
    const file = pick.sourceRevision ? paper.attachments.find(item =>
      item.sourceId === pick.sourceId && item.revision === pick.sourceRevision) : undefined
    if (pick.sourceRevision) {
      if (!file || file.revoked || file.count < 1 || !['text', 'partial'].includes(file.quality)) throw new ApiError(409, null)
      readable++
    } else if (pick.sourceId !== pick.id) throw new ApiError(409, null)
    titles.push(titleOf(paper))
    versions.push(file?.fingerprint)
  }
  await verifyOriginals()
  return { picks, titles, readable, versions, verifyOriginals }
}

export async function openAssistantPapers(
  sessionId: string, inputs: AssistantPaperInput[], signal: AbortSignal, onLost: () => void, picks?: SourceSelection[],
) {
  signal.throwIfAborted()
  const count = picks?.length ?? inputs.length
  if (!count || count > 64 || (picks && inputs.length)) throw new AssistantSourceError('research.library.invalid')
  let lease: LibraryLease | undefined
  let closing = false
  function close() {
    closing = true
    return lease?.close().catch(() => {}) ?? Promise.resolve()
  }
  try {
    lease = await acquireLibrary(sessionId, signal)
    signal.throwIfAborted()
    void lease.closed.then(() => {
      if (closing || signal.aborted) return
      void close()
      onLost()
    })
    const { api } = lease
    const selection = picks ? await selectedPapers(api, picks) : await choosePapers(api, inputs)
    api.signal.throwIfAborted()
    const { picks: expectedPicks, titles, verifyOriginals } = selection
    const reader = { sessionId, revision: lease.state.revision, picks: expectedPicks, api, verifyOriginals, subscribe: lease.subscribe }
    return {
      ...selection, close, reader,
      async readFigures(queries: string[]) {
        try {
          const result = await readPaperFigures(api, expectedPicks, titles, queries)
          // The managed PDF may be current while the user's path now points
          // at a different edition. Withdraw the result in that case.
          await verifyOriginals()
          api.signal.throwIfAborted()
          return result
        } catch (cause) {
          if (cause instanceof AssistantSourceError) throw cause
          throw new AssistantSourceError(libraryError(cause))
        }
      },
      readEvidence: (terms?: readonly string[]) => readPaperEvidence(api, expectedPicks, titles, terms),
    }
  } catch (error) {
    await close()
    signal.throwIfAborted()
    if (error instanceof AssistantSourceError) throw error
    throw new AssistantSourceError(libraryError(error))
  }
}

// Only an exact active repository subscription in the anonymous github.com
// partition can be used. Do not resume paused targets or include unrelated rows.
async function selectedRepositories(
  client: GitHubClient, targets: Map<string, string>, signal: AbortSignal, cached?: Set<string>,
) {
  const { subscriptions } = await client.request<{ subscriptions: Subscription[] }>('subscriptions', undefined, signal)
  // A local-only lookup is read-only even when this anonymous connection has
  // scheduled refreshes. A new active watch would join a future network sync.
  if (cached) {
    for (const sub of subscriptions) {
      if (!sub.active || sub.frozen || sub.target.kind !== 'repository' || !sub.lastSuccess) continue
      const name = sub.target.value.toLowerCase()
      if (cached.has(name)) targets.set(researchIdSchema.parse(sub.id), name)
    }
  }
  const byId = new Map(subscriptions.map(sub => [sub.id, sub]))
  const accepted: Subscription[] = []
  for (const [id, name] of targets) {
    const sub = byId.get(id)
    if (sub?.active === true && sub.frozen === false && sub.target.kind === 'repository' &&
      sub.target.value.toLowerCase() === name && (!sub.repo || sub.repo.toLowerCase() === name)) accepted.push(sub)
  }
  return accepted
}

export async function openAssistantGitHub(
  sessionId: string, repositories: string[], sync: boolean, signal: AbortSignal, onLost: () => void,
  { subscriptionId, cacheOnly }: { subscriptionId?: string; cacheOnly?: boolean } = {},
) {
  signal.throwIfAborted()
  const names = new Set(repositories.map(value => value.trim().toLowerCase()))
  if (!names.size || names.size > 64 || [...names].some(name =>
    !/^(?!-)[a-z\d-]{1,100}(?<!-)\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/.test(name))) {
    throw new AssistantSourceError('research.github.invalid')
  }
  const lifetime = new AbortController()
  const client = new GitHubClient(sessionId, notice => {
    if (lifetime.signal.aborted || !(notice.type === 'revoked' || notice.type === 'access' && notice.rotated)) return
    void close()
    onLost()
  })
  function close(): Promise<void> {
    lifetime.abort()
    return client.close()
  }
  signal.addEventListener('abort', close, { once: true, signal: lifetime.signal })
  try {
    const access = await client.enable()
    // The watchlist may already have an anonymous public connection. Reuse
    // it without resetting its schedule. Never borrow a private account.
    if (!['offline', 'public'].includes(access.mode) || access.host !== 'github.com' || access.login) throw new ApiError(403, null)
    const targets = new Map<string, string>()
    if ((subscriptionId !== undefined && (sync || names.size !== 1)) || (cacheOnly && sync)) throw new ApiError(409, null)
    for (const value of names) {
      if (subscriptionId !== undefined) {
        targets.set(researchIdSchema.parse(subscriptionId), value)
        continue
      }
      if (cacheOnly) continue
      const result = await client.request<{ id: string }>('subscriptions', {
        requestId: requestId(), change: { action: 'follow', target: { kind: 'repository', value } },
      }, lifetime.signal)
      targets.set(researchIdSchema.parse(result.id), value)
    }
    let selected = await selectedRepositories(client, targets, lifetime.signal,
      cacheOnly && subscriptionId === undefined ? names : undefined)
    if (cacheOnly && (selected.length !== names.size || new Set(selected.map(sub => targets.get(sub.id))).size !== names.size)) {
      throw new AssistantSourceError('research.workspace.noCache')
    }
    if (subscriptionId !== undefined && !selected[0]?.lastSuccess) throw new ApiError(409, null)
    let incomplete = selected.length !== names.size
    let inserted = 0
    if (sync && selected.length) {
      const online = access.mode === 'public' ? access : await client.configure('access', { mode: 'public', host: 'github.com' })
      if (online.mode !== 'public' || online.host !== 'github.com' || online.login) throw new ApiError(403, null)
      const requested = new Map<string, string>()
      for (const { id: subscriptionId } of selected) {
        const id = requestId()
        const start = await client.request<Job>('sync', { requestId: id, subscriptionId }, lifetime.signal)
        if (start.id !== id) throw new ApiError(409, null)
        const job = await finishJob(start, lifetime.signal, jobId => client.request<Job>('jobs/' + jobId))
        const report = job.reports[0]
        if (job.status !== 'done' || job.total !== 1 || job.reports.length !== 1 || report?.subscriptionId !== subscriptionId) {
          incomplete = true
          continue
        }
        if (!report.complete || report.gaps.length) incomplete = true
        if (!report.gaps.some(gap => gap === 'revoked' || gap === 'missing' || gap === 'changed')) {
          requested.set(subscriptionId, targets.get(subscriptionId)!)
          if (Number.isSafeInteger(report.inserted) && report.inserted > 0) inserted += report.inserted
        }
      }
      // Changing access rotates the epoch. Refresh the authorized view before
      // the caller obtains the Brainstorm snapshot for this exact selection.
      selected = await selectedRepositories(client, requested, lifetime.signal)
    }
    lifetime.signal.throwIfAborted()
    if (selected.length !== names.size || selected.some(sub => !sub.lastSuccess || sub.gaps.length)) incomplete = true
    return {
      ids: selected.map(sub => sub.id), names: selected.map(sub => targets.get(sub.id)!),
      incomplete, inserted: sync ? inserted : undefined, publicOnly: true as const, close,
      readEvidence: () => readRepositoryEvidence(client, selected, lifetime.signal),
    }
  } catch (error) {
    await close()
    signal.throwIfAborted()
    if (error instanceof AssistantSourceError) throw error
    throw new AssistantSourceError(messageFor(error))
  }
}
