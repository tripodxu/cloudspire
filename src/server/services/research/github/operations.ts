import { createResearchRun } from '../../../../services/research/run.js'
import type { EvidenceRef, ResearchPage, ResearchQuery, ResearchSource } from '../../../../shared/research.js'
import { compareLocal, recommend, trend } from './insights.js'
import { periods, periodEvents } from './reports.js'
import { createGitHubSource, summarize } from './source.js'
import { invalid, unsafe, versionTag } from './domain.js'
import type { GitHubStore } from './store.js'
import type { EventSummary, GitHubEvent, Subscription } from './types.js'

export type View = {
  store: GitHubStore
  grantId: string
  signal: AbortSignal
  guard(): void
  now: number
  selection: unknown
  selected: Subscription[]
}

// All data access is by an owner-issued, versioned selection. Callers never get
// database paths, authorization material or a way to add another subscription.
export function githubReader(view: View) {
  const { selected, grantId, store, signal, guard } = view
  const scopeId = store.identity.scopeId
  const source = createGitHubSource({
    scopeId, grantId, reader: store, selected,
    canRead() {
      guard()
      return !signal.aborted
    },
  })
  const run = createResearchRun({ scopeId, signal, selection: view.selection, sources: { github: source } })
  return { source, run }
}

export type AuthorizedSource = { scopeId: string; sourceIds: string[]; source: Required<ResearchSource> & { kind: 'github' } }

export async function search(view: View, query: ResearchQuery) {
  const { run } = githubReader(view)
  const result = await run.search('github', 'github', query)
  if (result.status !== 'ok') return result
  // Show the exact matching span even when it falls beyond the feed preview.
  const events: EventSummary[] = []
  for (const ref of result.page.refs) {
    const checked = await run.resolve('github', ref)
    view.guard()
    const event = view.store.event(ref.sourceId, ref.unitId)
    if (checked.status !== 'verified' || !event || event.revision !== ref.revision) {
      result.page.incomplete = true
      continue
    }
    events.push({ ...summarize(view.store.identity.scopeId, event), ref, quote: checked.quote })
  }
  return { ...result, events }
}

export async function resolve(view: View, ref: EvidenceRef) {
  const resolution = await githubReader(view).run.resolve('github', ref)
  if (resolution.status !== 'verified') return resolution
  view.guard()
  const event = view.store.event(ref.sourceId, ref.unitId)
  if (!event || event.revision !== ref.revision) return { status: 'unavailable' as const }
  return { ...resolution, url: event.url }
}

function ambiguousReleaseBody(event: GitHubEvent) {
  if (event.kind !== 'release') return false
  // An empty release body can be stored as the name, the tag, or the complete
  // title. Even a matching version in that fallback is not an independent quote.
  const separator = event.title.indexOf(' · ')
  const name = separator < 0 ? event.title : event.title.slice(separator + 3).trim()
  const body = event.text.trim()
  return body === name || body === event.title ||
    (event.title.length >= 255 && (body.startsWith(name) || body.startsWith(event.title)))
}

// One bounded local page. Reserve space per selected subscription so a busy
// repository cannot crowd out quieter sources. Return anchors only: the
// borrower still has to resolve each quotation against the current grant.
export function publicActivityOverview(view: View): ResearchPage {
  const { store, selected, guard } = view
  guard()
  if (store.identity.visibility !== 'public' || !selected.length) invalid()
  const refs: EvidenceRef[] = []
  const pageSize = 20
  const perSource = Math.max(1, Math.floor(pageSize / selected.length))
  let incomplete = false
  for (const sub of selected) {
    guard()
    if (refs.length >= pageSize) return { refs, incomplete: true }
    const rows = store.events(sub.id, { limit: perSource + 1, reviewOnly: true, citableOnly: true })
    if (!sub.lastSuccess || sub.gaps.length || rows.length > perSource) incomplete = true
    for (const event of rows.slice(0, perSource)) {
      if (event.subscriptionId !== sub.id || event.labels.includes('unlisted') ||
          event.labels.includes('binary') || !event.text.trim() || ambiguousReleaseBody(event)) {
        incomplete = true
        continue
      }
      if (event.labels.includes('truncated')) incomplete = true
      refs.push(summarize(store.identity.scopeId, event).ref)
    }
  }
  return { refs, incomplete }
}

export function feed(view: View, options: {
  query?: string; limit?: number; offset?: number; since?: number; kind?: string; reviewOnly?: boolean
} = {}) {
  const { store, selected } = view
  const limit = options.limit ?? 40
  const offset = options.offset ?? 0
  if (options.query && unsafe(options.query) || selected.length > 1 && offset) invalid()
  const items = new Map<string, GitHubEvent>()
  const versionReview = options.reviewOnly && options.query && versionTag.test(options.query)
  let incomplete = false
  for (const sub of selected) {
    if (sub.gaps.length || !sub.lastSuccess) incomplete = true
    for (const row of store.events(sub.id, { ...options, limit: limit + 1, offset })) {
      if (versionReview && ambiguousReleaseBody(row)) {
        incomplete = true
        continue
      }
      // A repo and a more specific subscription may observe the same upstream revision.
      if (!items.has(row.id)) items.set(row.id, row)
    }
  }
  const events = [...items.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    .slice(0, limit).map(event => summarize(store.identity.scopeId, event))
  return { events, incomplete, more: items.size > limit }
}

export function details(view: View, offset = 0) {
  const { store, selected, now } = view
  const sub = selected[0]!
  // Bound the local scan independently of how much remote history is available.
  const sample = store.activity(sub.id, 10_000)
  return {
    subscription: sub, trend: trend(sample, now, !!sub.gaps.length || sample.length === 10_000 || !sub.lastSuccess),
    briefs: periods(store, sub.id, offset), nextAt: Math.max(store.quota().untilMs, store.pollUntil(sub.id)),
  }
}

export function brief(view: View, period: string, offset: number) {
  return periodEvents(view.store, view.selected[0]!.id, period, offset)
}

export function comparison(view: View, left: string, right: string) {
  const sub = view.selected[0]!
  const before = view.store.event(sub.id, left)
  const after = view.store.event(sub.id, right)
  if (!before || !after || left === right || before.labels.includes('unlisted') || after.labels.includes('unlisted')) invalid()
  return { ...compareLocal(before, after), left: summarize(view.store.identity.scopeId, before), right: summarize(view.store.identity.scopeId, after) }
}

export function recommendations(view: View, query: string, paper?: string) {
  const sample: EventSummary[] = []
  const { store, selected } = view
  const batch = Math.min(200, Math.floor(1500 / Math.max(1, selected.length)))
  let incomplete = false
  for (const sub of selected) {
    const items = store.events(sub.id, { limit: batch + 1 })
    if (sub.gaps.length || !sub.lastSuccess || items.length > batch) incomplete = true
    for (const e of items.slice(0, batch)) sample.push(summarize(store.identity.scopeId, e, 1024))
  }
  return { results: recommend(sample, { query, paper, subscriptions: selected, now: view.now }), incomplete, sampled: sample.length }
}

export async function agentEvents(view: View, input: { action: string; query?: string; limit?: number }) {
  if (input.action === 'search' && input.query) {
    const result = await search(view, { sourceIds: view.selected.map(s => s.id), query: input.query, limit: input.limit ?? 12 })
    return result.status === 'ok'
      ? { events: result.events, incomplete: result.page.incomplete || !!result.page.nextCursor }
      : { events: [], incomplete: true }
  }
  const analyze = input.action === 'analyze'
  const result = feed(view, {
    query: input.query, limit: input.limit ?? 12, since: analyze ? view.now - 7 * 86_400_000 : 0, reviewOnly: analyze,
  })
  const { run } = githubReader(view)
  const events: EventSummary[] = []
  for (const event of result.events) {
    const value = await run.resolve('github', event.ref)
    view.guard()
    if (value.status !== 'verified' || value.quote !== event.quote || event.ref.start !== 0) {
      result.incomplete = true
      continue
    }
    events.push(event)
  }
  return { events, incomplete: result.incomplete || result.more }
}
