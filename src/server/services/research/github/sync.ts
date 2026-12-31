import { z } from 'zod/v4'
import { discovery, hash, SyncFailure } from './domain.js'
import { encodePath, firstSha, githubPage, remote } from './normalize.js'
import type { Checkpoint, CommitPage, GitHubStore } from './store.js'
import { counters, type GitHubConnection, type WireResult } from './transport.js'
import type { Gap, Subscription, SyncReport, Target } from './types.js'

const day = 86_400_000
const stages = {
  repository: ['repo', 'releases', 'tags', 'issues', 'tip', 'commits', 'changes', 'latest'],
  project: ['repo', 'releases', 'tags', 'issues', 'tip', 'commits', 'changes', 'latest', 'readme'],
  dependency: ['repo', 'releases', 'tags'],
  release: ['repo', 'releases', 'tags'],
  issue: ['repo', 'issue'],
  pr: ['repo', 'pr'],
  branch: ['repo', 'tip', 'commits', 'changes', 'latest'],
  file: ['repo', 'tip', 'commits', 'changes', 'contents'],
  directory: ['repo', 'tip', 'commits', 'changes', 'latest'],
} as const

type Stage = (typeof stages)[keyof typeof stages][number] | 'discovery'

function phases(kind: Target['kind']): readonly Stage[] {
  return discovery(kind) ? ['discovery'] : stages[kind as keyof typeof stages]
}

function pathFor(stage: Stage, sub: Subscription, cursor: Checkpoint, page: number) {
  const { kind, value, detail } = sub.target
  const root = `/repos/${sub.repo?.toLowerCase() ?? value}`
  const q = new URLSearchParams({ per_page: '100', page: String(page) })
  // A whole-day overlap retains conditional cache hits and equal timestamps across refreshes.
  const start = sub.lastSuccess ? Math.floor(sub.lastSuccess / day) * day - day : cursor.start - 14 * day
  const since = new Date(Math.max(0, start)).toISOString().replace('.000Z', 'Z')
  switch (stage) {
    case 'discovery':
      if (kind === 'organization' || kind === 'developer') {
        return `/${kind === 'organization' ? 'orgs' : 'users'}/${value}/repos?${q}&sort=updated&direction=desc`
      }
      q.set('q', `${kind === 'topic' ? 'topic:' : ''}${value} is:public`)
      return `/search/repositories?${q}&sort=updated&order=desc`
    case 'repo': return root
    case 'releases': case 'tags': return `${root}/${stage}?${q}`
    case 'issue': return `${root}/issues/${detail}`
    case 'pr': return `${root}/pulls/${detail}`
    case 'issues':
      q.set('since', since)
      return `${root}/issues?${q}&state=all&sort=updated&direction=desc`
    case 'tip':
    case 'commits':
      if (stage === 'tip') {
        q.set('per_page', '1')
        if (kind === 'branch') q.set('sha', detail!)
      } else {
        if (sub.head && kind !== 'file' && kind !== 'directory' && !cursor.gaps.includes('orphan')) return null
        q.set('since', since)
        q.set('sha', cursor.ref!)
      }
      if (kind === 'file' || kind === 'directory') q.set('path', detail!)
      return `${root}/commits?${q}`
    case 'changes':
      return !sub.head || sub.head === cursor.ref || cursor.missingBase ? null : `${root}/compare/${sub.head}...${cursor.ref}?${q}`
    case 'latest':
      return sub.head && !cursor.gaps.includes('orphan') ? null : `${root}/commits/${cursor.ref}?${q}`
    case 'contents': return `${root}/contents/${encodePath(detail!)}?ref=${cursor.ref}`
    case 'readme': return `${root}/readme?ref=${cursor.ref}`
  }
}

function normalize(
  stage: Stage, result: WireResult, sub: Subscription, cursor: Checkpoint,
  store: GitHubStore, connection: GitHubConnection, token?: string,
): CommitPage {
  const { validator, data, unchanged } = result
  const { target } = sub
  const priorGaps = cursor.gaps
  cursor.gaps = []
  const out = githubPage(connection.host, target, cursor, token)
  const page: CommitPage = { cursor, items: out.events, links: out.links }
  if (stage === 'repo') {
    const identity = unchanged
      ? { repoId: validator.repoId, repo: validator.repo }
      : out.repo(data, connection.private, sub.repo)
    if (!identity.repo || !identity.repoId || sub.repoId && identity.repoId !== sub.repoId) throw new SyncFailure('revoked')
    validator.repo = identity.repo
    validator.repoId = identity.repoId
    page.canonical = { repo: identity.repo, repoId: identity.repoId }
  } else if (stage === 'tip') {
    if (!unchanged) validator.ref = firstSha(data)
    if (!validator.ref) throw new SyncFailure('partial')
    cursor.ref = validator.ref
    validator.next = false
  } else if (!unchanged && stage === 'discovery') {
    let rows
    if (target.kind === 'topic' || target.kind === 'keyword') {
      const matches = remote(z.object({
        total_count: z.int().nonnegative(), incomplete_results: z.boolean(), items: z.array(z.unknown()).max(100),
      }), data)
      rows = matches.items
      if (matches.incomplete_results || validator.next && rows.length !== 100) throw new SyncFailure('partial')
      if (matches.total_count > 1000 && (!validator.next || cursor.page === 10)) {
        out.note('truncated')
        validator.next = false
      } else if (!validator.next && matches.total_count > (cursor.page - 1) * 100 + rows.length) {
        throw new SyncFailure('partial')
      }
    } else rows = remote(z.array(z.unknown()).max(100), data)
    for (const row of rows) out.repo(row, false)
  } else if (!unchanged) {
    if (!sub.repo || !sub.repoId) throw new SyncFailure('malformed')
    const project = out.project(sub.repo, sub.repoId)
    const list = () => remote(z.array(z.unknown()).max(100), data)
    switch (stage) {
      case 'releases':
        list().forEach(project.release)
        break
      case 'tags':
        for (const item of list()) project.tag(item, entity => store.latest(sub.id, entity))
        break
      case 'issues':
        list().forEach(project.issue)
        break
      case 'pr': case 'issue':
        project.issue(data)
        break
      case 'commits':
        list().forEach(project.commit)
        break
      case 'changes':
        project.compare(data, sub.head!, cursor.ref!, cursor.page === 1, validator.next)
        break
      case 'latest':
        project.single(data, cursor.ref!)
        break
      case 'contents': case 'readme':
        project.contents(data, cursor.ref!)
        break
    }
    if (out.listed.length) validator.entities = out.listed
  }
  if (!unchanged) validator.gaps = cursor.gaps
  cursor.gaps = [...new Set([...priorGaps, ...(validator.gaps ?? [])])]
  if (stage === 'releases' || stage === 'tags') page.listed = validator.entities ?? []
  page.finishListing = stage === 'tags' && !validator.next
  return page
}

export type SyncOptions = {
  store: GitHubStore
  connection: GitHubConnection
  subscriptionId: string
  signal: AbortSignal
  limit?: number
  guard: () => void
  onComplete?: (cursor: Checkpoint, sub: Subscription) => void
}

export async function syncSubscription(options: SyncOptions): Promise<SyncReport> {
  const { store, connection, subscriptionId, signal, guard } = options
  const { now } = connection.runtime
  const started = performance.now()
  const stats = counters()
  const limit = options.limit ?? 24
  const reader = connection.reader(signal, stats, limit, store)
  let unchangedPages = 0
  let listed: string[] = []
  const report = (complete: boolean, gaps: Gap[], retryAt = 0): SyncReport => {
    const until = Math.max(connection.retryAt, store.quota().untilMs, retryAt)
    return {
      ...stats, subscriptionId, complete, gaps, nextAt: until > now() ? until : 0,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
    }
  }
  signal.throwIfAborted()
  guard()
  let sub = store.get(subscriptionId)
  if (!sub.active || connection.host !== store.identity.host || connection.principal !== store.identity.principal ||
    connection.private !== (store.identity.visibility === 'private')) throw new SyncFailure('revoked')
  const pollUntil = store.pollUntil(subscriptionId)
  if (Math.max(connection.retryAt, store.quota().untilMs) > now()) return report(false, ['rate'], pollUntil)
  if (pollUntil > now()) return report(false, [sub.gaps.includes('network') ? 'network' : 'poll'], pollUntil)
  const cursor = store.begin(sub, now())
  const plan = phases(sub.target.kind)
  if (cursor.phase >= plan.length) throw new SyncFailure('malformed')
  // Repeat the last committed page after a process/network interruption.
  let overlap: string | undefined
  if (cursor.page > 1 && !cursor.resumeExact) {
    cursor.page--
    overlap = cursor.previous ?? (cursor.page === 1 ? cursor.first ?? undefined : undefined)
  }
  delete cursor.resumeExact
  delete cursor.pollUntil
  const cacheKey = (path: string) => hash('GET', connection.version, 'application/vnd.github+json', connection.root, connection.principal, path)
  const fetchPage = (path: string) => reader.get(path, store.validator(sub, cacheKey(path)))
  try {
    if (connection.private) await reader.verify(sub.repo ?? sub.target.value, sub.repoId)
    else if (cursor.phase > 0 && plan[0] === 'repo') {
      // A saved name can now point at an unrelated repository. Check the
      // stable ID before attaching any resumed page to the previous source.
      const fresh = await fetchPage(pathFor('repo', sub, cursor, 1)!)
      const canonical = normalize('repo', fresh, sub, cursor, store, connection).canonical
      if (!sub.repoId || !canonical || canonical.repo !== sub.repo) throw new SyncFailure('drift')
    }
    for (;;) {
      signal.throwIfAborted()
      guard()
      if (store.get(sub.id).generation !== sub.generation) throw new SyncFailure('changed')
      const stage = plan[cursor.phase]
      let page: CommitPage = { cursor, items: [] }
      let next = false
      if (stage) {
        const path = pathFor(stage, sub, cursor, cursor.page)
        if (path) {
          let result: WireResult | undefined
          try {
            result = await fetchPage(path)
          } catch (error) {
            // A vanished comparison base does not prove deletion. Re-read the pinned head and flag the gap.
            if (!(error instanceof SyncFailure) || error.gap !== 'missing' ||
              !['changes', 'contents', 'readme'].includes(stage)) throw error
            if (!cursor.gaps.includes('orphan')) cursor.gaps.push('orphan')
            if (stage === 'changes') {
              cursor.missingBase = true
              if (!['directory', 'file'].includes(sub.target.kind)) cursor.phase -= 2
            }
          }
          if (result) {
            // The overlap belongs to the old sweep. Mixing two revisions of it
            // would mark missing releases as present and advance a false watermark.
            if (overlap && (overlap !== result.validator.signature || !result.validator.next)) throw new SyncFailure('drift')
            overlap = undefined
            const token = await connection.checkCredential(signal)
            page = normalize(stage, result, sub, cursor, store, connection, token)
            next = result.validator.next
            if (next) cursor.previous = result.validator.signature
            if (!result.unchanged || result.validator.notBefore || result.linkChanged) {
              page.validator = { key: cacheKey(path), value: result.validator }
            }
            if (cursor.page === 1) cursor.first = result.validator.signature
            if (!next && cursor.page > 1) {
              const firstPath = pathFor(stage, sub, cursor, 1)!
              const key = cacheKey(firstPath)
              const prior = store.validator(sub, key)
              const first = await reader.get(firstPath, prior)
              if (cursor.first !== first.validator.signature || !first.validator.next) throw new SyncFailure('drift')
              // The consistency probe can renew X-Poll-Interval even with a 304.
              // Preserve the normalized entities needed by future unchanged pages.
              if (first.validator.notBefore || !first.unchanged) {
                page.firstValidator = { key, value: { ...prior, ...first.validator } }
              }
            }
          }
        }
        if (next) {
          if (++cursor.page > 10_000) throw new SyncFailure('limit')
          // Only coalesce unchanged pages. A crash can replay up to 12 conditional
          // reads, but no new evidence or server-imposed poll deadline is deferred.
          if (!page.validator && unchangedPages < 12 && stats.requests + 3 < limit) {
            listed.push(...(page.listed ?? []))
            unchangedPages++
            continue
          }
        } else {
          cursor.phase++
          cursor.page = 1
          cursor.first = null
          delete cursor.previous
        }
      }
      if (unchangedPages) {
        if (listed.length) page.listed = listed.concat(page.listed ?? [])
        listed = []
        unchangedPages = 0
      }
      page.complete = cursor.phase >= plan.length
      // Avoid advancing at an artificial search or diff limit. Preserve the sample but not a completeness claim.
      const incomplete = cursor.gaps.some(reason => reason !== 'unlisted')
      if (page.complete && connection.private) await reader.verify(sub.repo ?? sub.target.value, sub.repoId)
      signal.throwIfAborted()
      guard()
      stats.received += page.items.length
      const added = store.db.transaction(() => {
        const count = store.commit(sub, page, now())
        if (page.complete) {
          options.onComplete?.(cursor, store.get(sub.id))
        }
        return count
      }).immediate()
      stats.inserted += added
      if (page.complete) {
        connection.finishSweep(store)
        return report(!incomplete, cursor.gaps)
      }
      sub = store.get(sub.id)
      if (stats.received && page.items.length >= 50) await Bun.sleep(0)
    }
  } catch (error) {
    signal.throwIfAborted()
    guard()
    const gap = error instanceof SyncFailure ? error.gap : error instanceof Error && error.name === 'TimeoutError' ? 'deadline' : 'network'
    const retryAt = error instanceof SyncFailure ? error.retryAt : 0
    // Only endpoint waits can resume this exact page. An account-wide delay
    // is stored separately and still requires overlap validation on resume.
    store.stop(sub, gap === 'poll' ? 'partial' : gap, gap === 'rate' ? 0 : retryAt)
    return report(false, [...new Set([...cursor.gaps, gap])], retryAt)
  }
}
