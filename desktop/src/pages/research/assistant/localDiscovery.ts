import type { Catalog, LibraryApi } from '@/components/research/library/libraryApi'
import type { Feed, GitHubClient, Subscription, SubscriptionList } from '@/pages/research/github/client'
import { researchIdSchema } from '../../../../../src/shared/research'
import { hasBooleanLookup, paperLookupTerms, passageMatcher } from './passageMatch'

type Paper = { id: string; title: string }
type Repository = { id: string; name: string }
type Matches<T> = { status: 'ok' | 'empty' | 'unavailable'; items: T[]; incomplete: boolean }
export type LocalDiscovery = { papers: Matches<Paper>; repositories: Matches<Repository> }

type Sources = {
  papers?: Pick<LibraryApi, 'post' | 'signal'>
  github?: Pick<GitHubClient, 'request'>
  currentGitHub: () => boolean
}
type Ranked<T> = { item: T; score: number }
const limit = 5
const maxTerms = 4
const pageSize = 16
const unavailable = <T>(): Matches<T> => ({ status: 'unavailable', items: [], incomplete: true })

function ranked<T>(rows: Map<string, Ranked<T>>, incomplete: boolean): Matches<T> {
  const best = Array.from(rows.values()).sort((a, b) => b.score - a.score).slice(0, limit)
  return { status: best.length ? 'ok' : 'empty', items: best.map(row => row.item), incomplete: incomplete || rows.size > limit }
}

// Route only short terms to local indexes. Never forward the prompt, file
// paths, attachment names or a model-generated instruction as an API command.
function terms(question: string, publicPhrase = '') {
  const clean = (text: string) => text.slice(0, 1024)
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|\\\\|(?:^|\s)[~/])\S+/giu, ' ')
  const original = paperLookupTerms(clean(question))
  const alternate = paperLookupTerms(clean(publicPhrase))
  const result = new Set<string>()
  for (let i = 0; i < Math.max(original.length, alternate.length); i++) {
    for (const term of [original[i], alternate[i]]) {
      if (term && /^[\p{L}\p{M}\p{N} _+().-]+$/u.test(term)) result.add(term)
    }
  }
  return [...result]
}

async function readPapers(api: NonNullable<Sources['papers']>, queries: string[], signal: AbortSignal) {
  const matches = new Map<string, Ranked<Paper>>()
  const match = passageMatcher(undefined, queries)
  let incomplete = queries.length > maxTerms
  for (const query of queries.slice(0, maxTerms)) {
    signal.throwIfAborted()
    const page = await api.post<Catalog>('catalog', { query, limit: pageSize, fullText: false }, signal)
    if (!Array.isArray(page.records) || page.records.length > pageSize) return unavailable<Paper>()
    incomplete ||= page.incomplete !== false || page.next !== undefined
    for (const row of page.records) {
      const title = row.citation?.title?.trim()
      if (!researchIdSchema.safeParse(row.id).success || !title || title.length > 2048 ||
          /[\p{Cc}\p{Cs}]|^(?:[a-z]:[\\/]|\\\\|\/)/iu.test(title)) {
        incomplete = true
        continue
      }
      const { keywords, authors, journal, doi, arxiv } = row.citation
      const metadata = [title, ...(keywords ?? []), ...(authors ?? []), journal, doi, arxiv].filter(Boolean).join(' ')
      const score = match?.(metadata)?.score
      // An unexposed label can match the catalog search. It is insufficient
      // to imply topical relevance to the user.
      if (!score) { incomplete = true; continue }
      const key = row.workId || doi || arxiv || row.id
      if ((matches.get(key)?.score ?? 0) < score) matches.set(key, { item: { id: row.id, title }, score })
    }
  }
  return ranked(matches, incomplete)
}

function followed(row: Subscription) {
  const name = row.target?.value
  return row.active === true && row.frozen === false && row.target?.kind === 'repository' && !row.target.detail &&
    researchIdSchema.safeParse(row.id).success && typeof name === 'string' &&
    /^(?!-)[a-z\d-]{1,100}(?<!-)\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/iu.test(name) &&
    (!row.repo || row.repo.toLowerCase() === name.toLowerCase()) &&
    Number.isSafeInteger(row.generation) && row.generation >= 0 && Array.isArray(row.gaps) &&
    !row.gaps.some(gap => gap === 'revoked' || gap === 'missing' || gap === 'changed')
}

async function readRepositories(sources: Sources, queries: string[], signal: AbortSignal) {
  const { github, currentGitHub } = sources
  if (!github || !currentGitHub()) return unavailable<Repository>()
  const subscriptions = async () => {
    signal.throwIfAborted()
    if (!currentGitHub()) throw new Error('GitHub access changed')
    const result = await github.request<SubscriptionList>('subscriptions', undefined, signal)
    return result.subscriptions.filter(followed)
  }
  const rows = await subscriptions()
  const matches = new Map<string, Ranked<Repository>>()
  if (!rows.length || !queries.length) return ranked(matches, false)
  const byId = new Map(rows.map(row => [row.id, row]))
  const match = passageMatcher(undefined, queries)
  let incomplete = queries.length > maxTerms || rows.some(row => !row.lastSuccess || row.gaps.length > 0)
  function consider(row: Subscription, extra = '') {
    const name = row.target.value
    const key = name.toLowerCase()
    const score = match?.(name + ' ' + name.replace(/[-_./]/gu, ' ') + ' ' + extra)?.score
    if (score && score > (matches.get(key)?.score ?? 0)) matches.set(key, { item: { id: row.id, name }, score })
  }
  for (const row of rows) consider(row)
  if (rows.some(row => row.repoId)) {
    for (const query of queries.slice(0, maxTerms)) {
      signal.throwIfAborted()
      if (!currentGitHub()) return unavailable<Repository>()
      const page = await github.request<Feed>('events', { query, limit: pageSize }, signal)
      if (!Array.isArray(page.events) || page.events.length > pageSize) return unavailable<Repository>()
      incomplete ||= page.incomplete !== false || page.more !== false
      for (const event of page.events) {
        const row = byId.get(event.subscriptionId)
        if (!row?.repoId || row.repoId !== event.repoId || row.target.value.toLowerCase() !== event.repo?.toLowerCase()) continue
        consider(row, [event.title, event.quote, ...(event.stats?.topics ?? [])].join(' '))
      }
    }
    // Never show a match from a subscription withdrawn during a multi-page read.
    const latest = new Map((await subscriptions()).map(row => [row.id, row]))
    if (latest.size !== byId.size || rows.some(row => {
      const now = latest.get(row.id)
      return !now || now.generation !== row.generation || now.repoId !== row.repoId || now.target.value !== row.target.value
    })) return unavailable<Repository>()
  }
  return ranked(matches, incomplete)
}

export async function discoverLocal(
  sources: Sources, question: string, signal: AbortSignal, publicPhrase?: string,
): Promise<LocalDiscovery> {
  signal.throwIfAborted()
  // Independent literal searches cannot honor negation or Boolean expressions.
  if (hasBooleanLookup(question)) return { papers: unavailable(), repositories: unavailable() }
  const queries = terms(question, publicPhrase)
  if (!queries.length) return { papers: unavailable(), repositories: unavailable() }
  const { papers: api } = sources
  const papers = api && !api.signal.aborted
    ? await readPapers(api, queries, signal).catch(() => unavailable<Paper>()) : unavailable<Paper>()
  signal.throwIfAborted()
  const repositories = await readRepositories(sources, queries, signal).catch(() => unavailable<Repository>())
  signal.throwIfAborted()
  return {
    papers: api && !api.signal.aborted ? papers : unavailable(),
    repositories: sources.currentGitHub() ? repositories : unavailable(),
  }
}
