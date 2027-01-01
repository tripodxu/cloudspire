import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import type { GitHubToolInput } from '../../../../tools/GitHubIntelligenceTool/schema.js'
import { hash, invalid, safePath, SyncFailure, unsafe } from './domain.js'
import { commitHistory } from './history.js'
import { firstSha, githubPage, remote } from './normalize.js'
import type { View } from './operations.js'
import { inspectLines, paperId, type TraceFile } from './traceEvidence.js'
import { counters, type GitHubConnection } from './transport.js'
import type { Subscription } from './types.js'

export type TraceInput = Extract<GitHubToolInput, { action: 'trace' }>
type Recheck = 'same' | 'changed' | 'missing' | 'no-match' | 'not-checked' | 'partial' | 'limited' | 'stale' | 'access-failed'
type Result = Partial<ReturnType<typeof inspectLines>> & {
  status: string; reason?: string; retryAt?: number
  repo?: string; repoId?: string; head?: string; generation?: number
  candidates?: string[]; next?: number; more?: boolean; mode?: 'cached' | 'pinned'
  documentationGap?: ReturnType<typeof failure>
  recheck?: { source?: Recheck; readme?: Recheck }
  history?: { incomplete: boolean; sampled: number }
  run?: { status: string; verified: false; revision?: string }
}

const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const commitTree = z.array(z.object({ commit: z.object({ tree: z.object({ sha }) }) })).length(1)
const treeSchema = z.object({
  sha, truncated: z.boolean(), tree: z.array(z.object({
    path: z.string(), mode: z.string(), type: z.string(), sha,
  })).max(100_000),
})
const blobSchema = z.object({
  sha, size: z.int().positive().max(512 * 1024), encoding: z.literal('base64'), content: z.string().max(768 * 1024),
})
const sourcePath = /(?:^|\/)(?:Dockerfile|Makefile|CMakeLists\.txt|[^/]+\.(?:ya?ml|json|toml|ini|cfg|conf|nml|py|pyi|c|h|cpp|hpp|cc|cxx|cu|f(?:or|77|90|95|03|08)?|r|m|jl|ncl|sh|fish|bash|ps1|m?[jt]sx?|go|rs|scala|java|lua|sql))$/iu
const documentation = /(?:^|\/)readme(?:\.(?:md|markdown|rst|txt))?$/iu

function scoped(sub: Subscription, path: string) {
  if (!safePath(path) || path.length > 256 || path.includes('%')) return false
  if (sub.target.kind === 'file') return path === sub.target.detail
  if (sub.target.kind === 'directory') return path.startsWith(sub.target.detail + '/')
  return true
}

type Index = {
  paths: string[]
  incomplete: boolean
  read(path: string): Promise<TraceFile | undefined>
}

// The cache may contain a patch with the same path and SHA. Only complete
// file:<head>:<path> events are snapshots. Never treat a diff offset as a line.
function cached(view: View, sub: Subscription): Index {
  const rows = view.store.events(sub.id, { kind: 'file', repoId: sub.repoId!, limit: 65, citableOnly: true })
  const paths = rows.flatMap(row => row.sha === sub.head && row.path && scoped(sub, row.path) ? [row.path] : [])
  return {
    paths: [...new Set(paths)], incomplete: true,
    async read(path) {
      const row = view.store.latest(sub.id, 'file:' + sub.head + ':' + path)
      if (!row) return
      if (row.kind !== 'file' || row.sha !== sub.head || row.repoId !== sub.repoId ||
          row.repo !== sub.repo || row.path !== path || row.labels.includes('truncated') ||
          row.labels.includes('binary') || unsafe(row.text)) throw new SyncFailure('partial')
      return { path, text: row.text, eventRevision: row.revision }
    },
  }
}

// Access by Git object identity. The Contents endpoint can dereference a
// symlink. Do not follow it or a submodule into another path or repository.
async function pinned(view: View, sub: Subscription, connection: GitHubConnection): Promise<Index> {
  const { signal, guard, store } = view
  const reader = connection.reader(signal, counters(), 5, store)
  const root = '/repos/' + sub.repo!.toLowerCase()
  const get = async (path: string) => {
    guard()
    const result = await reader.get(root + path).catch(error => {
      signal.throwIfAborted()
      if (error instanceof SyncFailure) throw error
      throw new SyncFailure('network')
    })
    guard()
    return result.data
  }
  const page = githubPage(connection.host, sub.target, { start: view.now, gaps: [], page: 1 })
  const current = page.repo(await get(''), false)
  if (current.repoId !== sub.repoId || current.repo.toLowerCase() !== sub.repo!.toLowerCase()) throw new SyncFailure('revoked')
  const query = new URLSearchParams({ per_page: '1' })
  if (sub.target.kind === 'branch') query.set('sha', sub.target.detail!)
  if (sub.target.kind === 'file' || sub.target.kind === 'directory') query.set('path', sub.target.detail!)
  const tip = await get('/commits?' + query)
  if (firstSha(tip) !== sub.head) throw new SyncFailure('drift')
  const revision = remote(commitTree, tip)[0]!.commit.tree.sha
  const tree = remote(treeSchema, await get('/git/trees/' + revision + '?recursive=1'))
  if (tree.sha !== revision) throw new SyncFailure('drift')
  const blobs = new Map<string, string>()
  for (const file of tree.tree) {
    if (file.type !== 'blob' || !['100644', '100755'].includes(file.mode) || !scoped(sub, file.path)) continue
    if (blobs.has(file.path)) throw new SyncFailure('malformed')
    blobs.set(file.path, file.sha)
  }
  return {
    paths: [...blobs.keys()], incomplete: tree.truncated,
    async read(path) {
      const id = blobs.get(path)
      if (!id) return
      const blob = remote(blobSchema, await get('/git/blobs/' + id))
      const encoded = blob.content.replace(/[\r\n]/g, '')
      const bytes = Buffer.from(encoded, 'base64')
      if (blob.sha !== id || bytes.length !== blob.size || bytes.toString('base64') !== encoded ||
          createHash(id.length === 40 ? 'sha1' : 'sha256').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') !== id) {
        throw new SyncFailure('malformed')
      }
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
      catch { throw new SyncFailure('partial') }
      if (!text.trim() || /\0|\r(?!\n)/.test(text) || unsafe(text)) throw new SyncFailure('redacted')
      return { path, text, blob: id }
    },
  }
}

function failure(error: unknown) {
  if (!(error instanceof SyncFailure)) throw error
  const status: Recheck = error.gap === 'rate' ? 'limited' : error.gap === 'drift' ? 'stale'
    : ['revoked', 'network', 'missing'].includes(error.gap) ? 'access-failed' : 'partial'
  return { status, reason: error.gap, ...(error.retryAt && { retryAt: error.retryAt }) }
}

// Keep the result for each previously cited side even when there is no
// current excerpt to carry `previous`. Never copy an old anchor into a new tree.
function recheck(input: TraceInput, source: Recheck, readme: Recheck = source) {
  const prior = input.previous
  if (!prior?.source && !prior?.readme) return {}
  return { recheck: { ...(prior.source && { source }), ...(prior.readme && { readme }) } }
}

function current(excerpt: Result['source'], fallback: Recheck): Recheck {
  if (!excerpt) return fallback
  if (excerpt.previous === 'same' || excerpt.previous === 'changed') return excerpt.previous
  return excerpt.status === 'no-match' ? 'no-match' : 'partial'
}

export async function traceSource(view: View, input: TraceInput, connection?: GitHubConnection): Promise<Result> {
  view.guard()
  const [sub] = view.selected
  if (!sub || sub.id !== input.subscriptionId || view.selected.length !== 1 ||
      !['repository', 'branch', 'file', 'directory', 'project'].includes(sub.target.kind)) invalid()
  if (input.path && (!scoped(sub, input.path) || unsafe(input.path) || !sourcePath.test(input.path))) invalid()
  if (input.paper && !paperId(input.paper)) invalid()
  const project = sub.target.kind === 'project' ? paperId(sub.target.detail!) : undefined
  if (input.generation !== sub.generation || (input.head && input.head !== sub.head)) {
    return { status: 'stale', ...recheck(input, 'stale') }
  }
  if (!input.head || !sub.head || !sub.repo || !sub.repoId) {
    return { status: 'not-checked', reason: 'missing-head', ...recheck(input, 'not-checked') }
  }
  if (input.online && (!connection || connection.private || connection.host !== view.store.identity.host ||
      view.store.identity.visibility !== 'public')) {
    return { status: 'not-checked', reason: 'public-access-required', ...recheck(input, 'not-checked') }
  }

  const { head, repo, repoId, generation } = sub
  const page = await commitHistory(view, { subscriptionId: sub.id, generation, page: 1, online: false })
  const revisions = new Set(page.commits.map(row => row.sha))
  const incomplete = !revisions.has(head) || page.more || page.incomplete ||
    page.commits.some(row => row.parents?.some(parent => !revisions.has(parent)))
  const history = { incomplete, sampled: revisions.size }
  const meta = { head, repo, repoId, generation, history }
  try {
    const index = input.online ? await pinned(view, sub, connection!) : cached(view, sub)
    const candidates = index.paths.filter(p => sourcePath.test(p) && !unsafe(p))
    const offset = input.offset ?? 0
    const next = offset + 12 < candidates.length ? offset + 12 : undefined
    const only = !index.incomplete && candidates.length === 1 && (input.parameter || input.line) ? candidates[0] : undefined
    const requested = input.path ?? (sub.target.kind === 'file' ? sub.target.detail : only)
    const path = requested && sourcePath.test(requested) ? requested : undefined
    const markdown = index.paths.filter(p => documentation.test(p) && !unsafe(p))
    const readme = markdown.find(p => !p.includes('/')) ??
      markdown.find(p => path?.startsWith(p.slice(0, p.lastIndexOf('/') + 1))) ??
      markdown.find(p => /^(?:docs|\.github)\/[^/]+$/.test(p))
    let file: TraceFile | undefined, sourceGap: ReturnType<typeof failure> | undefined
    if (path) {
      try { file = await index.read(path) } catch (error) {
        view.guard()
        sourceGap = failure(error)
        // Only a local failure to validate one file leaves the other
        // eligible. Do not continue past a transport or authority failure.
        if (!input.previous?.readme || !['redacted', 'malformed', 'partial'].includes(sourceGap.reason)) {
          return { ...meta, ...sourceGap, ...recheck(input, sourceGap.status, 'not-checked') }
        }
      }
    }
    let doc: TraceFile | undefined, missing: ReturnType<typeof failure> | undefined
    if (readme) {
      try { doc = await index.read(readme) } catch (error) {
        if (error instanceof SyncFailure && error.gap === 'revoked') throw error
        missing = failure(error)
      }
    }
    view.guard()
    const { host } = view.store.identity
    const identity = hash(host, repoId, sub.id, sub.target)
    const lines = inspectLines('https://' + host + '/' + repo + '/blob/' + head, identity, input, file, doc, project)
    const absent = !input.online ? 'not-checked' : index.incomplete ? 'partial' : 'missing'
    const status = lines.source?.status === 'located' ? 'ok' : lines.source?.status ??
      (!input.online || !path && candidates.length ? 'not-read' : index.incomplete ? 'partial' : 'no-match')
    return {
      ...meta, mode: input.online ? 'pinned' : 'cached',
      candidates: candidates.slice(offset, offset + 12), next, more: next !== undefined || index.incomplete,
      ...lines, ...(missing && { documentationGap: missing }), status, ...sourceGap,
      ...recheck(input, current(lines.source, sourceGap?.status ?? (path ? absent : 'not-checked')),
        current(lines.readme, missing?.status ?? absent)),
      run: {
        status: !input.runRevision ? 'unreported' : input.runRevision === head ? 'declared-match' : 'version-conflict',
        verified: false, revision: input.runRevision,
      },
    }
  } catch (error) {
    view.guard()
    const gap = failure(error)
    return { ...meta, ...gap, ...recheck(input, gap.status) }
  }
}
