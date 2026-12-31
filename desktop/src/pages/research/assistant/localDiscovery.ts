import type { Catalog, LibraryApi } from '@/components/research/library/libraryApi'
import type { Feed, GitHubClient, Subscription, SubscriptionList } from '@/pages/research/github/client'
import { researchIdSchema } from '../../../../../src/shared/research'
import {
  hasResearchLiteral, researchConceptAliases, researchConcepts, researchSourceScope, withoutResearchSourceScope,
} from '../../../../../src/shared/researchTopics'
import { hasBooleanLookup, paperLookupTerms, passageMatcher } from './passageMatch'

type Paper = { id: string; title: string }
type Repository = { id: string; name: string }
type Matches<T> = { status: 'ok' | 'empty' | 'unavailable' | 'excluded'; items: T[]; incomplete: boolean }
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
const excluded = <T>(): Matches<T> => ({ status: 'excluded', items: [], incomplete: false })

function ranked<T>(rows: Map<string, Ranked<T>>, incomplete: boolean): Matches<T> {
  const best = Array.from(rows.values()).sort((a, b) => b.score - a.score).slice(0, limit)
  return { status: best.length ? 'ok' : 'empty', items: best.map(row => row.item), incomplete: incomplete || rows.size > limit }
}

// Share one set of concepts between the selected folder and the local indexes.
// Literal searches must not be expanded, even by a separate public keyword hint.
export function localTerms(question: string, hint = '') {
  const words = paperLookupTerms(question)
  if (hasResearchLiteral(question)) return { words, concepts: [] }
  const text = question.normalize('NFKC').toLowerCase().replaceAll('_', ' ')
  const keys = new Set([...researchConcepts(text), ...researchConcepts(hint)])
  const concepts = [...keys].slice(0, 8).map(key => {
    const aliases = researchConceptAliases(key)
    const direct = aliases.find(alias => words.includes(alias)) ?? aliases.find(alias => text.includes(alias)) ?? key
    const translated = aliases.filter(alias => /\p{Script=Han}/u.test(alias) !== /\p{Script=Han}/u.test(direct))
    // Give local vocabulary a slot alongside the original and canonical
    // heading. Prefer independent words over inflections or short acronyms.
    const alternate = translated.find(alias => !alias.includes(key) && paperLookupTerms(alias).length) ?? translated[0]
    return { key, aliases: [...new Set([direct, ...(alternate ? [alternate] : []), ...aliases])] }
  })
  // A multiword subject (e.g. sea surface temperature) is one match. Do
  // not boost aliases, or match a less specific constituent by itself.
  const all = new Set([...words, ...paperLookupTerms(hint)])
  const literal = [...all].filter(word => !concepts.some(row => row.aliases.some(alias => alias.includes(word))))
  return { words: literal, concepts }
}

// Interleave topics before spending the remaining literal lookup budget on
// aliases. Only short terms, never the prompt or a path, reach the indexes.
function terms(question: string, publicPhrase = '') {
  const clean = (text: string) => text.slice(0, 1024)
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|\\\\|(?:^|\s)[~/])\S+/giu, ' ')
  const { words, concepts } = localTerms(clean(question), clean(publicPhrase))
  const literal = words.filter(term => /^[\p{L}\p{M}\p{N} _+().-]+$/u.test(term))
  const groups = [...concepts.map(row => row.aliases), ...literal.map(word => [word])]
  const queries = new Set<string>()
  for (let i = 0; groups.some(group => i < group.length); i++) {
    for (const group of groups) if (group[i]) queries.add(group[i]!)
  }
  const exact = literal.map(term => passageMatcher(undefined, [term]))
  function match(text: string, subject = text) {
    const topics = concepts.length ? researchConcepts(subject.replaceAll('_', ' ')) : []
    return concepts.filter(row => topics.includes(row.key)).length + exact.filter(test => test?.(text)).length
  }
  return { queries: [...queries], match }
}

async function readPapers(api: NonNullable<Sources['papers']>, { queries, match }: ReturnType<typeof terms>, signal: AbortSignal) {
  const matches = new Map<string, Ranked<Paper>>()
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
      const score = match(metadata, [title, ...(keywords ?? [])].join(' '))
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

async function readRepositories(sources: Sources, { queries, match }: ReturnType<typeof terms>, signal: AbortSignal) {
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
  let incomplete = queries.length > maxTerms || rows.some(row => !row.lastSuccess || row.gaps.length > 0)
  function consider(row: Subscription, extra = '') {
    const name = row.target.value
    const key = name.toLowerCase()
    const score = match(name + ' ' + name.replace(/[-_./]/gu, ' ') + ' ' + extra)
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
  const scope = researchSourceScope(question)
  if (!scope.papers && !scope.repositories) return { papers: excluded(), repositories: excluded() }
  const text = withoutResearchSourceScope(question)
  // Independent literal searches cannot honor negation or Boolean expressions.
  const lookup = !hasBooleanLookup(text) && terms(text, publicPhrase)
  if (!lookup || !lookup.queries.length) return {
    papers: scope.papers ? unavailable() : excluded(),
    repositories: scope.repositories ? unavailable() : excluded(),
  }
  const api = scope.papers ? sources.papers : undefined
  const papers = api && !api.signal.aborted
    ? await readPapers(api, lookup, signal).catch(() => unavailable<Paper>()) : unavailable<Paper>()
  signal.throwIfAborted()
  const repositories = scope.repositories
    ? await readRepositories(sources, lookup, signal).catch(() => unavailable<Repository>()) : excluded<Repository>()
  signal.throwIfAborted()
  return {
    papers: !scope.papers ? excluded() : api && !api.signal.aborted ? papers : unavailable(),
    repositories: scope.repositories && !sources.currentGitHub() ? unavailable() : repositories,
  }
}
