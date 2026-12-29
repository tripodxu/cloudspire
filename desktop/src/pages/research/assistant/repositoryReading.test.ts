import { describe, expect, it, vi } from 'vitest'
import type { EventSummary, Feed, GitHubClient, Subscription } from '@/pages/research/github/client'
import { readRepositoryEvidence } from './repositoryReading'

const seen = Date.parse('2025-01-04T12:00:00Z')
function selected(id = 'alpha'): Subscription {
  return {
    id, active: true, frozen: false, generation: 3, repo: 'Lab/' + id, repoId: 'node-' + id,
    target: { kind: 'repository', value: 'lab/' + id }, lastSuccess: seen, lastAttempt: seen, gaps: [], head: null,
  }
}

function issue(number: number, sub = selected()): EventSummary {
  const id = 'event-' + number
  const quote = 'Original text ' + number
  return {
    id, quote, seen, kind: 'issue', title: '#' + number + ' Not the verified text', labels: [],
    repo: sub.repo!, repoId: sub.repoId!, subscriptionId: sub.id, revision: 'revision-' + id,
    at: Date.parse('2024-12-31T23:59:59Z') + number * 1000,
    url: 'https://github.com/' + sub.repo + '/issues/' + number,
    ref: { kind: 'github', version: 1, scopeId: 'scope', sourceId: sub.id, unitId: id, revision: 'revision-' + id,
      start: 0, end: quote.length, digest: 'd'.repeat(64) },
  }
}

function offline(events: EventSummary[], snapshot = [selected()]) {
  const controller = new AbortController()
  const feed: Feed = { events, incomplete: false, more: false }
  const request = vi.fn(async (action: string, data: { subscriptionId: string; limit: number } | undefined, signal: AbortSignal) => {
    expect(signal).toBe(controller.signal)
    if (action === 'subscriptions' && !data) return { subscriptions: snapshot }
    if (action === 'events' && data) return feed
    throw Error('Unexpected action')
  })
  const verify = vi.fn(async (_event: EventSummary) => true)
  const client = { request, verify, closed: false }
  const read = (subscriptions = [selected()]) =>
    readRepositoryEvidence(client as unknown as GitHubClient, subscriptions, controller.signal)
  return { client, read, feed, controller }
}

describe('offline repository activity', () => {
  it('uses verified excerpts and UTC event dates in reverse order, without syncing or following anything', async () => {
    const commit = { ...issue(3), kind: 'commit' as const, sha: 'b'.repeat(40), url: 'https://github.com/Lab/alpha/commit/' + 'b'.repeat(40) }
    const release = { ...issue(2), kind: 'release' as const, title: 'test/v2 · public build',
      url: 'https://github.com/Lab/alpha/releases/tag/test%2Fv2' }
    const pr = { ...issue(1), kind: 'pr' as const, url: 'https://github.com/Lab/alpha/pull/1' }
    const { read, client, controller } = offline([pr, commit, release])
    expect(await read()).toEqual([{ name: 'lab/alpha', incomplete: false,
      items: [commit, release, pr].map(event => ({ date: '2025-01-01', text: event.quote, url: event.url })) }])
    expect(client.verify.mock.calls.map(([item]) => item.id)).toEqual([commit.id, release.id, pr.id])
    expect(client.request.mock.calls).toEqual([
      ['events', { subscriptionId: 'alpha', limit: expect.any(Number) }, controller.signal],
      ['subscriptions', undefined, controller.signal],
    ])
  })

  it('marks local gaps, truncation, too many events, duplicates and unverified items', async () => {
    const recent = issue(6)
    const { read, client, feed } = offline([recent, recent, issue(5), issue(4), issue(3), issue(2)])
    client.verify.mockResolvedValueOnce(false)
    const [result] = await read()
    expect(result?.items.map(item => item.text)).toEqual([issue(5).quote, issue(4).quote, issue(3).quote])
    expect(result?.incomplete).toBe(true)
    expect(client.verify).toHaveBeenCalledTimes(4)
    feed.events = [issue(1)]
    feed.more = true
    expect(await read()).toMatchObject([{ incomplete: true }])
    feed.more = false
    feed.events = [{ ...issue(1), labels: ['truncated'] }]
    expect(await read()).toMatchObject([{ incomplete: true }])
    feed.events = []
    expect(await read()).toEqual([{ name: 'lab/alpha', incomplete: true, items: [] }])
    client.request.mockRejectedValueOnce(new Error('internal failure'))
    expect(await read()).toEqual([{ name: 'lab/alpha', incomplete: true, items: [] }])
  })

  it('rejects foreign rows, invalid locators, local observation times and unbound evidence before verification', async () => {
    const item = issue(1)
    const bad: Partial<EventSummary>[] = [
      { subscriptionId: 'other' }, { repo: 'Other/alpha' }, { repoId: 'different-node' },
      { ref: { ...item.ref, kind: 'paper' } }, { ref: { ...item.ref, sourceId: 'other' } },
      { ref: { ...item.ref, unitId: 'different' } }, { revision: 'different' }, { quote: 'edited' },
      { at: -1 }, { at: NaN }, { at: seen + 1 }, { seen: Number.MAX_SAFE_INTEGER }, { labels: ['unlisted'] },
      { url: item.url + '?x=1' }, { url: item.url + '#extra' }, { url: item.url.replace('github.com', 'github.com.invalid') },
      { url: issue(2).url }, { url: item.url.replace('/issues/', '/pull/') }, { url: item.url.replace('/Lab/', '/else/') },
      { kind: 'commit', sha: 'd'.repeat(40), url: 'https://github.com/Lab/alpha/commit/' + 'e'.repeat(40) },
      { kind: 'release', title: 'v1', url: 'https://github.com/Lab/alpha/releases/tag/v2' },
      { kind: 'tag', sha: 'b'.repeat(40), url: 'https://github.com/Lab/alpha/commit/' + 'b'.repeat(40) },
    ]
    for (const patch of bad) {
      const { read, client } = offline([{ ...item, ...patch }])
      expect(await read(), JSON.stringify(patch)).toEqual([{ name: 'lab/alpha', incomplete: true, items: [] }])
      expect(client.verify).not.toHaveBeenCalled()
    }
  })

  it('never expands a failed or unauthorized selection and bounds total work across many subscriptions', async () => {
    const { read, client } = offline([])
    await read([{ ...selected(), active: false }, { ...selected('b'), frozen: true },
      { ...selected('c'), repo: 'Other/c' }, { ...selected('d'), repoId: null },
      { ...selected('e'), gaps: ['revoked'] }, { ...selected('f'), target: { kind: 'organization', value: 'lab' } }])
    expect(client.request).not.toHaveBeenCalled()
    const many = Array.from({ length: 64 }, (_, i) => selected('project-' + i))
    const rows = await read(many)
    expect(rows).toHaveLength(many.length)
    expect(rows.every(row => row.incomplete && !row.items.length)).toBe(true)
    expect(client.request.mock.calls.reduce((count, [, body]) => count + (body?.limit ?? 0), 0)).toBeLessThanOrEqual(24)
  })

  it('finds a recent commit when locally timestamped file rows filled the first page', async () => {
    const file = { ...issue(2), kind: 'file' as const }
    const { client, read, feed, controller } = offline([file])
    feed.more = true
    const commit = { ...issue(1), kind: 'commit' as const, sha: 'e'.repeat(40),
      url: 'https://github.com/Lab/alpha/commit/' + 'e'.repeat(40) }
    client.request.mockResolvedValueOnce(feed).mockResolvedValueOnce({ events: [commit], more: false, incomplete: false })
    expect(await read()).toEqual([{ name: 'lab/alpha', incomplete: true,
      items: [{ text: commit.quote, url: commit.url, date: '2025-01-01' }] }])
    expect(client.request.mock.calls[1]).toEqual(['events',
      { subscriptionId: 'alpha', kind: 'commit', limit: expect.any(Number) }, controller.signal])
    expect(client.verify.mock.calls).toEqual([[commit]])
  })

  it('keeps incomplete status at the final read and discards excerpts when it fails', async () => {
    const { read, client, feed } = offline([issue(1)], [{ ...selected(), gaps: ['partial'] }])
    expect(await read()).toMatchObject([{ incomplete: true, items: [{ text: issue(1).quote }] }])
    client.request.mockResolvedValueOnce(feed).mockRejectedValueOnce(new Error('offline'))
    expect(await read()).toEqual([{ name: 'lab/alpha', incomplete: true, items: [] }])
  })

  it('discards the whole result if entry access, the subscription generation or the client changes', async () => {
    for (const snapshot of [[], [{ ...selected(), generation: 4 }], [{ ...selected(), active: false }],
      [{ ...selected(), repoId: 'new-node' }], [{ ...selected(), gaps: ['missing' as const] }]]) {
      const { read } = offline([issue(1)], snapshot)
      await expect(read()).rejects.toMatchObject({ name: 'AbortError' })
    }
    const { read, client } = offline([issue(2), issue(1)])
    client.verify.mockResolvedValueOnce(true).mockRejectedValueOnce({ status: 403 })
    await expect(read()).rejects.toMatchObject({ name: 'AbortError' })
    client.verify.mockImplementationOnce(async () => { client.closed = true; return true })
    await expect(read()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('pins the subscription generation before the first await even if a caller refreshes in place', async () => {
    const same = selected()
    const { client, read } = offline([issue(1)], [same])
    client.verify.mockImplementationOnce(async () => { same.generation++; return true })
    await expect(read([same])).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('stops during verification even if the verifier has not settled', async () => {
    const { read, client, controller } = offline([issue(2), issue(1)])
    let started!: () => void
    const verifying = new Promise<void>(resolve => { started = resolve })
    client.verify.mockImplementationOnce(() => { started(); return new Promise<boolean>(() => {}) })
    const pending = read()
    await verifying
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(client.verify).toHaveBeenCalledTimes(1)
    expect(client.request).toHaveBeenCalledTimes(1)
  })
})
