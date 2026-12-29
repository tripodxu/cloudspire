import type { EventSummary, Feed, GitHubClient, Subscription } from '@/pages/research/github/client'
import { evidenceRefSchema, researchIdSchema } from '../../../../../src/shared/research'

export type RepositoryReading = {
  name: string
  incomplete: boolean
  items: { date: string; text: string; url?: string }[]
}

const maxCandidates = 24
const perRepository = 3

function expired(): never {
  throw new DOMException('Repository access ended', 'AbortError')
}

function available(sub: Subscription) {
  return sub.active === true && sub.frozen === false && sub.target.kind === 'repository' &&
    !sub.target.detail && sub.repo?.toLowerCase() === sub.target.value.toLowerCase() &&
    !!sub.repoId && Number.isSafeInteger(sub.generation) && sub.generation >= 0 &&
    researchIdSchema.safeParse(sub.id).success && Array.isArray(sub.gaps) &&
    !sub.gaps.some(gap => gap === 'revoked' || gap === 'missing' || gap === 'changed')
}

// Match the locator generated for this specific event. A URL merely sharing
// github.com and a repository prefix does not identify the same change.
function matchesUrl(event: EventSummary) {
  const root = 'https://github.com/' + event.repo
  switch (event.kind) {
    case 'commit':
      return !!event.sha && /^[a-f0-9]{40,64}$/.test(event.sha) && event.url === root + '/commit/' + event.sha
    case 'issue':
    case 'pr': {
      const number = /^#([1-9]\d*)\s/.exec(event.title)?.[1]
      return !!number && event.url === root + (event.kind === 'pr' ? '/pull/' : '/issues/') + number
    }
    case 'release': {
      const prefix = root + '/releases/tag/'
      if (!event.url.startsWith(prefix)) return false
      try {
        const tag = decodeURIComponent(event.url.slice(prefix.length))
        return tag.split('/').every(piece => piece && piece !== '.' && piece !== '..') &&
          !/[\\?#\p{Cc}\p{Cf}]/u.test(tag) && event.url === prefix + encodeURIComponent(tag) &&
          (event.title === tag || event.title.startsWith(tag + ' · '))
      } catch { return false }
    }
    // Repository descriptions and locally timed tag/file/comparison
    // observations do not establish the date of a change upstream.
    default: return false
  }
}

function matchesEvent(event: EventSummary, sub: Subscription) {
  return event.subscriptionId === sub.id && event.repoId === sub.repoId &&
    typeof event.repo === 'string' && event.repo.toLowerCase() === sub.target.value.toLowerCase() &&
    Number.isSafeInteger(event.at) && event.at > 0 && Number.isSafeInteger(event.seen) &&
    event.at <= event.seen && event.seen <= Date.now() &&
    Array.isArray(event.labels) && !event.labels.includes('unlisted') && !event.labels.includes('binary') &&
    typeof event.url === 'string' && typeof event.title === 'string' && matchesUrl(event) &&
    typeof event.quote === 'string' && event.quote.trim() && event.quote.length <= 480 &&
    evidenceRefSchema.safeParse(event.ref).success && event.ref.kind === 'github' &&
    event.ref.sourceId === sub.id && event.ref.unitId === event.id && event.ref.revision === event.revision &&
    event.ref.end - event.ref.start === event.quote.length
}

export async function readRepositoryEvidence(
  client: GitHubClient, subscriptions: Subscription[], signal: AbortSignal,
): Promise<RepositoryReading[]> {
  function check() {
    if (client.closed || signal.aborted) expired()
  }
  // verify() is also bound to the client lifetime, but takes no caller signal.
  // Stop waiting immediately on cancellation and never expose a late result.
  async function read<T>(request: () => Promise<T>): Promise<T | undefined> {
    check()
    let cancel!: () => void
    const cancellation = new Promise<never>((_, reject) => {
      cancel = () => reject(new DOMException('Cancelled', 'AbortError'))
      signal.addEventListener('abort', cancel, { once: true })
    })
    try {
      const result = await Promise.race([request(), cancellation])
      check()
      return result
    } catch (error) {
      check()
      const cause = error as { name?: string; status?: number } | undefined
      if (cause?.name === 'AbortError' || [401, 403, 404, 409, 410, 499].includes(cause?.status ?? 0)) expired()
      return undefined
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  check()
  // Capture every selected binding up front. A caller may refresh its
  // subscription objects in place while an earlier request is pending.
  const selected = subscriptions.map(sub => ({ ...sub, target: { ...sub.target } }))
  const results: RepositoryReading[] = []
  const used: { sub: Subscription; result: RepositoryReading }[] = []
  let remaining = maxCandidates
  const page = Math.max(1, Math.min(6, Math.floor(maxCandidates / subscriptions.length)))
  let spare = Math.max(0, maxCandidates - page * subscriptions.length)
  for (const sub of selected) {
    if (sub.target.kind !== 'repository' || !/^(?!-)[a-z\d-]{1,100}(?<!-)\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i.test(sub.target.value)) continue
    const result: RepositoryReading = { name: sub.target.value.toLowerCase(), incomplete: true, items: [] }
    results.push(result)
    if (!available(sub) || remaining === 0) continue
    const limit = Math.min(page, remaining)
    remaining -= limit
    const feed = await read(() => client.request<Feed>('events', { subscriptionId: sub.id, limit }, signal))
    if (!Array.isArray(feed?.events) || !feed.events.length) continue
    result.incomplete = !sub.lastSuccess || !!sub.gaps.length || feed.incomplete !== false || feed.more !== false ||
      feed.events.length > limit
    const ids = new Set<string>()
    const urls = new Set<string>()
    let candidates = feed.events.slice(0, limit)
    // A single locally timed diff may fill the whole page with file rows.
    // Use only surplus capacity so other repositories keep their own budget.
    if (feed.more && spare && candidates.every(event => event &&
      ['file', 'comparison', 'tag', 'repository'].includes(event.kind))) {
      const count = Math.min(perRepository, spare)
      spare -= count
      remaining -= count
      const commits = await read(() => client.request<Feed>('events',
        { subscriptionId: sub.id, kind: 'commit', limit: count }, signal))
      candidates = Array.isArray(commits?.events)
        ? commits.events.slice(0, count).filter(event => event?.kind === 'commit') : []
    }
    const events = candidates.filter(event => {
      if (event && matchesEvent(event, sub)) return true
      result.incomplete = true
      return false
    }).sort((a, b) => b.at - a.at)
    for (const event of events) {
      if (result.items.length === perRepository) { result.incomplete = true; break }
      if (ids.has(event.id) || urls.has(event.url)) { result.incomplete = true; continue }
      ids.add(event.id)
      urls.add(event.url)
      if (await read(() => client.verify(event)) !== true) { result.incomplete = true; continue }
      if (event.labels.includes('truncated') || event.ref.start > 0 || event.quote.length >= 479) result.incomplete = true
      result.items.push({ date: new Date(event.at).toISOString().slice(0, 10), text: event.quote, url: event.url })
    }
    if (result.items.length) used.push({ sub, result })
  }

  // Each local read checks its own generation. Check the combined selection
  // again before returning an earlier repository's excerpts to the caller.
  if (used.length) {
    const latest = await read(() => client.request<{ subscriptions: Subscription[] }>('subscriptions', undefined, signal))
    if (!Array.isArray(latest?.subscriptions)) return results.map(row => ({ ...row, incomplete: true, items: [] }))
    for (const { sub, result } of used) {
      const current = latest.subscriptions.find(item => item.id === sub.id)
      if (!current || !available(current) || current.repoId !== sub.repoId || current.generation !== sub.generation ||
          current.target.value.toLowerCase() !== sub.target.value.toLowerCase()) expired()
      if (!current.lastSuccess || current.gaps.length) result.incomplete = true
    }
  }
  check()
  return results
}
