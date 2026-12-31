import { z } from 'zod/v4'
import { ApiError } from '../../../middleware/errorHandler.js'
import { bounded, invalid, SyncFailure, unavailable } from './domain.js'
import { firstSha, githubPage, remote } from './normalize.js'
import type { View } from './operations.js'
import { counters, type GitHubConnection } from './transport.js'
import type { CommitHistory, CommitLinks, HistoryCommit, Observation } from './types.js'

export type HistoryQuery = {
  subscriptionId: string
  generation: number
  page: number
  online: boolean
  head?: string
}

const pageSize = 40

function entry(item: Observation, links?: CommitLinks): HistoryCommit {
  if (!item.sha || item.kind !== 'commit') unavailable()
  const message = bounded(item.text, 2048)
  return {
    sha: item.sha, repo: item.repo, at: item.at, title: item.title, message,
    truncated: item.labels.includes('truncated') || message.length !== item.text.length, ...links,
  }
}

// The local graph uses the same version-checked events as evidence. Older
// GitHub pages are an explicit read-only view: they must never advance sync
// checkpoints or put historical commits into a new-activity digest.
export async function commitHistory(
  view: View, input: HistoryQuery, connection?: GitHubConnection,
): Promise<CommitHistory> {
  const { store, selected, signal, guard } = view
  guard()
  const sub = selected[0]
  if (!sub || sub.id !== input.subscriptionId || selected.length !== 1 ||
    !['repository', 'project', 'branch', 'file', 'directory'].includes(sub.target.kind)) invalid()
  if (sub.generation !== input.generation) throw ApiError.conflict('Selection changed')
  if (!input.online) {
    if (input.head) invalid()
    const rows = store.historyEvents(sub.id, (input.page - 1) * pageSize, pageSize + 1)
    const links = store.commitLinks(sub.id, rows.map(row => row.id))
    const commits = rows.slice(0, pageSize).map(row => entry(row, links.get(row.id)))
    return {
      commits, more: rows.length > pageSize,
      incomplete: !sub.lastSuccess || !!sub.gaps.length || commits.some(row => !row.parents),
    }
  }
  if (!connection) throw ApiError.forbidden('Network opt-in required')
  if (!sub.repo || !sub.repoId) unavailable()
  if (input.page === 1 ? !!input.head : !input.head) invalid()
  const reader = connection.reader(signal, counters(), 5, store)
  const root = '/repos/' + sub.repo.toLowerCase()
  const cursor = { start: view.now, page: input.page, gaps: [] }
  const out = githubPage(connection.host, sub.target, cursor, await connection.checkCredential(signal))
  // A reused repository name must not silently replace a followed project.
  const current = out.repo((await reader.get(root)).data, connection.private)
  if (current.repoId !== sub.repoId || current.repo.toLowerCase() !== sub.repo.toLowerCase()) throw new SyncFailure('revoked')
  const params = new URLSearchParams()
  if (sub.target.kind === 'file' || sub.target.kind === 'directory') params.set('path', sub.target.detail!)
  if (sub.target.kind === 'branch') params.set('sha', sub.target.detail!)
  guard()
  // If a large initial sync is incomplete, re-read the selected branch tip
  // before each page. Never let a caller choose an arbitrary commit to fetch.
  const head = sub.head ?? firstSha((await reader.get(root + '/commits?per_page=1&' + params)).data)
  if (input.head && input.head !== head) throw ApiError.conflict('Head changed')
  params.set('sha', head)
  params.set('per_page', String(pageSize))
  params.set('page', String(input.page))
  const result = await reader.get(root + '/commits?' + params)
  guard()
  const rows = remote(z.array(z.unknown()).max(pageSize), result.data)
  if (input.page === 1 && (rows[0] as { sha?: unknown } | undefined)?.sha !== head) throw new SyncFailure('drift')
  const project = out.project(sub.repo, sub.repoId)
  rows.forEach(project.commit)
  const commits = out.events.filter(row => row.kind === 'commit').map(row => entry(row, out.links.get(row.sha!)))
  return {
    head, commits, more: result.validator.next,
    incomplete: !!cursor.gaps.length || commits.some(row => !row.parents) || commits.length !== rows.length,
  }
}
