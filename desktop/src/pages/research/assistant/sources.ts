import { z } from 'zod/v4'
import { ApiError } from '@/api/client'
import {
  closeLibrary, libraryApi, libraryError, openLibrary, pickOf, requestId, titleOf, watchLibrary,
  type Detail, type ImportResult, type Job as PaperJob, type LibraryApi, type SourceSelection,
} from '@/components/research/library/libraryApi'
import type { TranslationKey } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { GitHubClient, messageFor, type Job, type Subscription } from '@/pages/research/github/client'
import { normalizeArxiv, normalizeDoi } from '../../../../../src/server/services/research/library/bibliography'
import { researchIdSchema } from '../../../../../src/shared/research'
import { readPaperEvidence } from './paperReading'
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

export type AssistantPaperInput = { path: string } | { identifier: string }

// The upload dialog only displays outcomes. Automatic selection additionally
// needs the server's edition revision and exact attachment identity.
const receipt = z.object({
  id: researchIdSchema, revision: researchIdSchema, sourceId: researchIdSchema.optional(),
  outcome: z.enum(['created', 'updated', 'unchanged', 'conflict']),
})

async function readPdf(path: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!/\.pdf$/i.test(path)) throw new AssistantSourceError('research.library.ingest.unsupported')
  const file = await getDesktopHost().files.readResearchFile(path)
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
    const original = await readPdf(input.path, api.signal)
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
  const originals = new Map<string, string>()
  for (const input of inputs) {
    api.signal.throwIfAborted()
    const item = await importOne(api, input)
    if ('path' in input && item.digest) originals.set(input.path, item.digest)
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
    for (const [path, digest] of originals) {
      const current = await readPdf(path, api.signal)
      if (current.digest !== digest) throw new AssistantSourceError('research.brainstorm.changed')
    }
  }
  return { picks, titles, readable, versions, verifyOriginals }
}

export async function openAssistantPapers(
  sessionId: string, inputs: AssistantPaperInput[], signal: AbortSignal, onLost: () => void,
) {
  signal.throwIfAborted()
  if (!inputs.length || inputs.length > 64) throw new AssistantSourceError('research.library.invalid')
  const lifetime = new AbortController()
  let opened: Awaited<ReturnType<typeof openLibrary>> | undefined
  let release: Promise<void> | undefined
  function close() {
    lifetime.abort()
    if (!opened) return Promise.resolve()
    return release ??= closeLibrary(opened.state, opened.base).catch(() => {})
  }
  try {
    opened = await openLibrary(sessionId, signal)
    signal.throwIfAborted()
    signal.addEventListener('abort', close, { once: true, signal: lifetime.signal })
    const { state, base } = opened
    const watch = await watchLibrary(state, base, lifetime.signal)
    void watch.closed.then(() => {
      if (lifetime.signal.aborted) return
      void close()
      onLost()
    })
    const api = libraryApi(sessionId, state.revision, base, lifetime.signal)
    const selection = await choosePapers(api, inputs)
    lifetime.signal.throwIfAborted()
    return { ...selection, close, readEvidence: (terms?: readonly string[]) =>
      readPaperEvidence(api, selection.picks, selection.titles, terms) }
  } catch (error) {
    await close()
    signal.throwIfAborted()
    if (error instanceof AssistantSourceError) throw error
    throw new AssistantSourceError(libraryError(error))
  }
}

// Only an exact active repository subscription in the anonymous github.com
// partition can be used. Do not resume paused targets or include unrelated rows.
async function selectedRepositories(client: GitHubClient, targets: Map<string, string>, signal: AbortSignal) {
  const { subscriptions } = await client.request<{ subscriptions: Subscription[] }>('subscriptions', undefined, signal)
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
) {
  signal.throwIfAborted()
  const names = new Set(repositories.map(value => value.trim().toLowerCase()))
  if (!names.size || names.size > 64 || [...names].some(name =>
    !/^(?!-)[a-z\d-]{1,100}(?<!-)\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/.test(name))) {
    throw new AssistantSourceError('research.github.invalid')
  }
  const lifetime = new AbortController()
  const client = new GitHubClient(sessionId, notice => {
    if (notice.type !== 'revoked' || lifetime.signal.aborted) return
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
    if (access.mode !== 'offline' || access.host !== 'github.com' || access.login) throw new ApiError(403, null)
    const targets = new Map<string, string>()
    for (const value of names) {
      const result = await client.request<{ id: string }>('subscriptions', {
        requestId: requestId(), change: { action: 'follow', target: { kind: 'repository', value } },
      }, lifetime.signal)
      targets.set(researchIdSchema.parse(result.id), value)
    }
    let selected = await selectedRepositories(client, targets, lifetime.signal)
    let incomplete = selected.length !== names.size
    let inserted = 0
    if (sync && selected.length) {
      const online = await client.configure('access', { mode: 'public', host: 'github.com' })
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
    throw new AssistantSourceError(messageFor(error))
  }
}
