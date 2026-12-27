import { diffLines } from 'diff'
import { bounded } from './domain.js'
import type { EventSummary, GitHubEvent, Recommendation, Subscription, Trend } from './types.js'

const WEEK = 7 * 86_400_000

function observed(a: EventSummary | GitHubEvent, b: EventSummary | GitHubEvent) {
  return a.seen - b.seen || a.at - b.at || a.id.localeCompare(b.id, 'en') ||
    a.subscriptionId.localeCompare(b.subscriptionId, 'en')
}

function activity() {
  const commits = new Set<string>()
  const contributors = new Set<string>()
  const closed = new Set<string>()
  const releases = new Set<string>()
  return {
    commits, contributors, closed, releases,
    counts: () => ({
      commits: commits.size,
      contributors: contributors.size,
      closed: closed.size,
      releases: releases.size,
    }),
  }
}

// Compare (now - 7d, now] with the preceding seven days. A backfilled commit
// belongs to its original week. Star/fork counts can only be dated by observation.
export function trend(events: readonly GitHubEvent[], now: number, incomplete: boolean): Trend {
  const boundary = now - WEEK
  const current = activity()
  const previous = activity()
  let latest: GitHubEvent | undefined
  let initial: GitHubEvent | undefined
  const repositories = new Set<string>()
  const seen = new Set<string>()
  const sorted = events.filter(event => event.seen <= now && event.at <= now)
    .sort((a, b) => a.at - b.at || observed(a, b))
  for (const event of sorted) {
    repositories.add(event.repoId)
    if (event.stats) {
      if (!latest || observed(latest, event) < 0) latest = event
      if (event.seen <= boundary && (!initial || observed(initial, event) < 0)) initial = event
      continue
    }

    const period = event.at > boundary ? current : event.at > boundary - WEEK ? previous : null
    const entity = event.kind === 'commit' ? event.sha ?? event.entity : event.entity
    const key = `${event.repoId}:${event.kind}:${entity}`
    if (event.kind === 'pr' || event.kind === 'issue') {
      if (event.labels.includes('open')) seen.delete(key)
      else if (event.labels.includes('closed') || event.labels.includes('merged')) {
        // Repeated edits to an already closed item aren't additional resolutions.
        if (!seen.has(key)) period?.closed.add(key)
        seen.add(key)
      }
    } else if (event.kind === 'release' && !event.labels.includes('unlisted')) {
      if (!seen.has(key)) period?.releases.add(key)
      seen.add(key)
    } else if (event.kind === 'commit' && period) {
      period.commits.add(key)
      if (event.author) period.contributors.add(event.author)
      else incomplete = true
    }
  }

  // Discovery subscriptions can include many repositories. Combining arbitrary
  // first and last snapshots would invent growth across unrelated projects.
  const stats = repositories.size === 1 ? latest?.stats ?? null : null
  const baseline = stats && latest && latest.seen > boundary ? initial : undefined
  return {
    ...current.counts(), previous: previous.counts(), stats,
    baseline: baseline?.seen ?? null,
    stars: stats && baseline?.stats ? stats.stars - baseline.stats.stars : null,
    forks: stats && baseline?.stats ? stats.forks - baseline.stats.forks : null,
    incomplete,
  }
}

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().trim()
}

function paperId(value: string) {
  const id = normalize(value)
  if (/^https?:\/\/arxiv\.org\/pdf\//.test(id)) {
    return id.replace(/^https?:\/\/arxiv\.org\/pdf\//, '').replace(/\.pdf$/, '')
  }
  return id.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*|arxiv:\s*|https?:\/\/arxiv\.org\/abs\/)/, '')
}

// Keep a short ASCII query such as "go" from matching "django". CJK words
// need not have separators. An identifier prefix isn't a paper reference.
function mentions(text: string, term: string, identifier = false): boolean {
  if (!term) return false
  if (!identifier && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(term)) {
    return text.includes(term)
  }
  const neighbor = identifier ? /[\p{L}\p{N}_-]/u : /[\p{L}\p{N}]/u
  for (let i = text.indexOf(term); i !== -1; i = text.indexOf(term, i + 1)) {
    const end = i + term.length
    if (neighbor.test(text[i - 1] ?? '') || neighbor.test(text[end] ?? '')) continue
    if (identifier && /^(?:[./][\p{L}\p{N}])/u.test(text.slice(end, end + 3))) continue
    return true
  }
  return false
}

type Interests = {
  query: string
  paper?: string
  subscriptions: readonly Subscription[]
  now: number
}

export function recommend(events: readonly EventSummary[], input: Interests): Recommendation[] {
  const active = new Map(input.subscriptions.filter(s => s.active && !s.frozen).map(s => [s.id, s]))
  const paper = paperId(input.paper ?? '')
  const terms = [...new Set(normalize(input.query).split(/\s+/).filter(Boolean))].slice(0, 12)
  const topics = new Set<string>()
  const keywords = new Set<string>()
  const owners = new Set<string>()
  const followed = new Set<string>()
  const linked = new Set<string>()
  for (const { target, repoId } of active.values()) {
    if (target.kind === 'topic') topics.add(normalize(target.value))
    else if (target.kind === 'keyword') keywords.add(normalize(target.value))
    else if (target.kind === 'organization' || target.kind === 'developer') owners.add(normalize(target.value))
    else if (repoId) {
      followed.add(repoId)
      if (target.kind === 'project' && paper && paperId(target.detail ?? '') === paper) linked.add(repoId)
    }
  }

  const snapshots = new Map<string, EventSummary>()
  const candidates = events.filter(e => active.has(e.subscriptionId) && !e.labels.includes('unlisted') &&
    e.seen <= input.now && e.at <= input.now)
  for (const event of candidates) {
    const old = snapshots.get(event.repoId)
    if (event.stats && (!old || observed(old, event) < 0)) snapshots.set(event.repoId, event)
  }
  for (const id of followed) {
    for (const topic of snapshots.get(id)?.stats?.topics ?? []) topics.add(normalize(topic))
  }

  // Use the strongest single piece of evidence per stable repository. More
  // subscriptions, more matching posts and higher star counts earn no bonus.
  const best = new Map<string, Recommendation>()
  const keywordList = [...keywords]
  for (const event of candidates) {
    const { repoId } = event
    const snapshot = snapshots.get(repoId)
    if (event.stats && snapshot !== event) continue
    const words = normalize(`${event.repo} ${event.title} ${event.quote}`)
    const tags = event.stats?.topics.map(normalize) ?? []
    const reasons: Recommendation['reasons'] = {}
    if (tags.some(tag => terms.includes(tag))) reasons.topic = 30
    const matches = terms.filter(term => mentions(words, term)).length
    if (matches) reasons.keyword = 12 * Math.min(matches, 3)
    if (paper && mentions(words.replace(/(arxiv\.org\/pdf\/[\w./-]+?)\.pdf\b/g, '$1'), paper, true)) reasons.paper = 44
    if (linked.has(repoId)) reasons.linked = 68

    // Explicit filters narrow the sample. An unrelated followed repository
    // should not outrank an empty result, even if it was pushed just now.
    if (terms.length || paper) {
      if (!Object.keys(reasons).length) continue
    } else {
      if (tags.some(tag => topics.has(tag))) reasons.topic = 30
      if (keywordList.some(term => mentions(words, term))) reasons.keyword = 12
    }
    if (followed.has(repoId) || owners.has(normalize((snapshot ?? event).repo.split('/')[0]!))) reasons.subscription = 8
    if (!Object.keys(reasons).length) continue
    const activityAt = event.stats ? event.stats.pushed : event.at
    if (activityAt != null && activityAt <= input.now && activityAt > input.now - WEEK) reasons.recent = 4
    if (event.at > input.now - 30 * 86_400_000 && (
      event.kind === 'release' || event.labels.some(label => ['merged', 'fix', 'security'].includes(label))
    )) reasons.maintenance = 8
    if ((snapshot ?? event).labels.includes('archived')) reasons.archived = -24
    const score = Object.values(reasons).reduce((total, weight) => total + weight, 0)
    const old = best.get(repoId)
    if (!old || score > old.score || (score === old.score && observed(old.evidence, event) < 0)) {
      best.set(repoId, { repo: snapshot?.repo ?? event.repo, score, evidence: event, reasons })
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score ||
    a.repo.localeCompare(b.repo, 'en') || a.evidence.repoId.localeCompare(b.evidence.repoId, 'en')).slice(0, 12)
}

type ComparedLine = { kind: 'added' | 'removed' | 'same'; text: string }

function compatible(left: GitHubEvent, right: GitHubEvent): boolean {
  if (left.repoId !== right.repoId || left.kind !== right.kind ||
    left.labels.includes('binary') || right.labels.includes('binary')) return false
  if (left.kind === 'release') return true
  if (left.kind !== 'file') return left.entity === right.entity
  const format = left.entity.split(':', 1)[0]
  return !!left.path && left.path === right.path && (format === 'patch' || format === 'file') &&
    right.entity.startsWith(`${format}:`)
}

export function compareLocal(left: GitHubEvent, right: GitHubEvent): { lines: ComparedLine[]; truncated: boolean } {
  if (!compatible(left, right)) return { lines: [], truncated: true }
  let truncated = left.labels.includes('truncated') || right.labels.includes('truncated')
  function prefix(text: string) {
    const sample = bounded(text, 16_384).split(/(?<=\n)/, 512).join('')
    if (sample.length < text.length) truncated = true
    return sample
  }
  const before = prefix(left.text)
  const after = prefix(right.text)
  const changes = diffLines(before, after, { oneChangePerToken: true, maxEditLength: 256 })
  if (!changes) return { lines: [], truncated: true }
  // Keep the first change visible even if a release has a long common preface.
  if (changes.length > 240) truncated = true
  const start = changes.length > 240 ? Math.max(0, changes.findIndex(row => row.added || row.removed) - 4) : 0
  const lines = changes.slice(start, start + 240).map<ComparedLine>(row => {
    if (row.value.length > 1024) truncated = true
    return { kind: row.added ? 'added' : row.removed ? 'removed' : 'same', text: bounded(row.value, 1024) }
  })
  return { lines, truncated }
}
