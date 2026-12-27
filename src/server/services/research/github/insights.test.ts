import { describe, expect, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { materialize } from './domain.js'
import { compareLocal, recommend, trend } from './insights.js'
import type { EventSummary, GitHubEvent, Observation, Stats, Subscription } from './types.js'

const now = Date.parse('2026-10-05T10:00:00Z')
const day = 86_400_000
const stats: Stats = { stars: 25, forks: 10, issues: 2, pushed: null, topics: ['retrieval'], language: 'Go' }

function event(fields: Partial<Observation>, daysAgo = 1, sub = 'watch'): GitHubEvent {
  const at = now - daysAgo * day
  return materialize({
    kind: 'repository', repo: 'lab/a', repoId: '11', entity: 'repo:11',
    title: 'sample', text: 'database', url: 'https://github.com/lab/a', labels: [], at,
    ...fields,
  }, sub, at)
}

function summary(fields: Partial<Observation>, daysAgo = 1, sub = 'watch'): EventSummary {
  const { text, entity: _entity, author: _author, ...data } = event(fields, daysAgo, sub)
  return {
    ...data, quote: text, ref: createEvidenceRef({
      scopeId: 'fixture', kind: 'github', revision: data.revision, sourceId: sub, unitId: data.id, text,
    }, 0, text.length),
  }
}

function watch(options: Partial<Subscription> = {}): Subscription {
  return {
    id: 'watch', target: { kind: 'topic', value: 'retrieval' }, active: true,
    frozen: false, repo: null, repoId: null, head: null, lastAttempt: null, lastSuccess: null,
    generation: 1, gaps: [], ...options,
  }
}

describe('local activity from pinned observations', () => {
  test('weekly windows are disjoint and ignore duplicates, revised releases and edits to closed PRs', () => {
    const log = [
      event({ kind: 'commit', entity: 'old', author: 'alice' }, 14),
      event({ kind: 'commit', entity: 'commit:1', sha: 'sha1', author: 'ben' }, 7),
      event({ kind: 'commit', entity: 'commit:2', sha: 'sha2', author: 'ben' }),
      event({ kind: 'commit', entity: 'other:2', sha: 'sha2', author: 'ben' }, 1, 'second'),
      event({ kind: 'commit', entity: 'commit:3', sha: 'sha3', author: 'ben' }, 0),
      event({ kind: 'commit', entity: 'future', author: 'future' }, -1),
      event({ kind: 'pr', entity: 'pr:1', labels: ['closed', 'merged'] }, 8),
      event({ kind: 'pr', entity: 'pr:1', labels: ['closed', 'merged'], title: 'edited' }),
      event({ kind: 'issue', entity: 'issue:2', labels: ['closed'] }, 12),
      event({ kind: 'issue', entity: 'issue:2', labels: ['open'] }, 3),
      event({ kind: 'issue', entity: 'issue:2', labels: ['closed'] }),
      event({ kind: 'release', entity: 'rel:3' }, 8),
      event({ kind: 'release', entity: 'rel:3', text: 'edited' }),
      event({ kind: 'release', entity: 'rel:4', labels: ['unlisted'] }),
    ]
    const sample = trend([...log, ...log].reverse(), now, false)
    expect(sample).toMatchObject({
      commits: 2, contributors: 1, closed: 1, releases: 0,
      previous: { commits: 1, contributors: 1, closed: 2, releases: 1 },
      incomplete: false, stars: null, forks: null,
    })
    expect(trend(log, now, false)).toEqual(sample)
  })

  test('counts late backfill by event time and snapshots by collection time, across a rename', () => {
    const old = event({ stats }, 10)
    const baseline = event({ stats: { ...stats, stars: 22, forks: 12 } }, 7)
    const latest = event({ repo: 'new/b', stats, at: now - 12 * day })
    const late = event({ kind: 'commit', entity: 'old', author: 'abc', at: now - 12 * day })
    expect(trend([latest, old, baseline, late], now, true)).toMatchObject({
      stats, baseline: now - 7 * day, stars: 3, forks: -2, incomplete: true,
      commits: 0, previous: { commits: 1 },
    })
    expect(trend([latest], now, false).stars).toBeNull()
    expect(trend([old, baseline], now, false).forks).toBeNull()
    expect(trend([old, { ...latest, repoId: 'another' }], now, false).stats).toBeNull()
    expect(trend([event({ kind: 'commit' })], now, false).incomplete).toBe(true)
  })
})

describe('sampled recommendations', () => {
  test('matches authorized interests and recomputes weighted scores without stars or duplicate votes', () => {
    const topic = summary({ stats, repo: 'lab/small' })
    const inactive = summary({ repo: 'lab/other', repoId: '12', stats: { ...stats, stars: 1_000_000 }, labels: ['archived'] })
    const bulk = Array.from({ length: 80 }, () => inactive)
    const other = summary({ repo: 'lab/no-match', repoId: '13', title: 'maintenance', stats: { ...stats, topics: [] } })
    const stale = summary({ repoId: '12', repo: 'before/rename', stats, text: 'retrieval notes' }, 2)
    const paused = summary({ repo: 'lab/secret', repoId: '14', stats, title: 'retrieval' }, 1, 'hidden')
    const input = {
      query: 'retrieval', now, subscriptions: [watch(), watch({ id: 'hidden', frozen: true })],
    }
    const candidates = [topic, ...bulk, other, stale, paused]
    const result = recommend(candidates, input)
    expect(result.map(r => r.repo)).toEqual(['lab/small', 'lab/other'])
    expect(result[0]?.reasons).toEqual({ topic: 30 })
    expect(result[0]?.evidence.ref.digest).toBe(topic.ref.digest)
    expect(result[1]?.reasons.archived).toBe(-24)
    for (const item of result) expect(item.score).toBe(Object.values(item.reasons).reduce((a, b) => a + b, 0))
    expect(recommend(candidates.reverse(), input)).toEqual(result)
    expect(recommend(candidates, { ...input, subscriptions: [watch({ active: false })] })).toEqual([])
    expect(recommend(candidates, { ...input, query: 'nonexistent' })).toEqual([])
  })

  test('distinguishes explicit work links, literal mentions and look-alike identifiers', () => {
    const linked = summary({ stats }, 1, 'paper')
    const mention = summary({
      repoId: '22', repo: 'lab/mention', kind: 'release', text: 'See https://doi.org/10.1200/sim-42.',
    })
    const falseMatches = ['10.1200/sim-421', 'x10.1200/sim-42', '10.1200/sim-42.2'].map((text, i) =>
      summary({ repoId: `fake${i}`, repo: `lab/fake${i}`, text }))
    const input = {
      paper: 'https://doi.org/10.1200/SIM-42', query: '', now,
      subscriptions: [watch(), watch({
        id: 'paper', target: { kind: 'project', value: 'lab/a', detail: 'doi:10.1200/sim-42' }, repoId: '11',
      })],
    }
    const result = recommend([mention, linked, ...falseMatches], input)
    expect(result.map(r => r.repo)).toEqual(['lab/a', 'lab/mention'])
    expect(result[0]?.reasons).toMatchObject({ linked: 68, subscription: 8 })
    expect(result[1]?.reasons).toEqual({ paper: 44, maintenance: 8, recent: 4 })
    expect(recommend([linked], { ...input, paper: '10.1200/other' })).toEqual([])
    const arxiv = summary({ text: 'arXiv:2601.12345v3' })
    expect(recommend([arxiv], { ...input, paper: 'arXiv:2601.12345v2' })).toEqual([])
    expect(recommend([arxiv], { ...input, paper: 'arXiv:2601.12345v3' })).toHaveLength(1)
  })

  test('picks the same proof across overlapping follows and skips unlisted releases', () => {
    const first = summary({ kind: 'release', text: 'retrieval' })
    const second = summary({ kind: 'release', text: 'retrieval' }, 1, 'watch-b')
    const gone = summary({ kind: 'release', repoId: '12', repo: 'lab/gone', text: 'retrieval', labels: ['unlisted'] })
    const input = { query: 'retrieval', now, subscriptions: [watch(), watch({ id: 'watch-b' })] }
    expect(first.id).toEqual(second.id)
    expect(recommend([first, second], input)).toEqual(recommend([second, first], input))
    expect(recommend([gone], input)).toEqual([])
  })

  test('matches an arXiv PDF citation and treats custom work IDs literally', () => {
    const pdf = summary({ text: 'https://arxiv.org/pdf/2601.12345v2.pdf' })
    expect(recommend([pdf], { query: '', paper: 'arxiv:2601.12345v2', now, subscriptions: [watch()] })).toHaveLength(1)
    expect(recommend([pdf], { query: '', paper: pdf.quote, now, subscriptions: [watch()] })[0]?.reasons.paper).toBe(44)
    const subscriptions = [watch({
      target: { kind: 'project', value: 'lab/a', detail: '10.1200/file.pdf' }, repoId: '11',
    })]
    expect(recommend([pdf], { query: '', paper: '10.1200/file', now, subscriptions })).toEqual([])
  })

  test('uses subscribed owners and keywords even when no explicit query was supplied', () => {
    const sample = summary({ text: 'Graph search engine' })
    const subscriptions = [watch({ target: { kind: 'organization', value: 'lab' } })]
    expect(recommend([sample], { query: '', now, subscriptions })[0]?.reasons).toEqual({ subscription: 8, recent: 4 })
    const keyword = watch({ target: { kind: 'keyword', value: 'graph' } })
    expect(recommend([sample], { query: '', now, subscriptions: [keyword] })[0]?.reasons.keyword).toBe(12)
  })

  test('uses followed topics and exact terms for alternatives, including Chinese text', () => {
    const rows = [
      summary({ stats }),
      summary({ repo: 'lab/alternative', repoId: '22', stats }),
      summary({ repo: 'lab/django', repoId: '33', title: '知识索引' }),
    ]
    const input = { query: '', subscriptions: [watch({ target: { kind: 'repository', value: 'lab/a' }, repoId: '11' })], now }
    expect(recommend(rows, input).map(r => r.repo)).toEqual(['lab/a', 'lab/alternative'])
    expect(recommend(rows, { ...input, query: 'go' })).toEqual([])
    expect(recommend(rows, { ...input, query: '索引' }).map(r => r.repo)).toEqual(['lab/django'])
  })
})

describe('bounded version comparison', () => {
  const left = event({ kind: 'release', entity: 'release:1', text: 'common\r\nold\nend' })
  const right = event({ kind: 'release', entity: 'release:2', text: 'common\r\nnew\nend' })
  test('can reconstruct both inputs exactly, preserving newline styles', () => {
    const result = compareLocal(left, right)
    expect(result.truncated).toBe(false)
    expect(result.lines.map(line => line.kind)).toEqual(['same', 'removed', 'added', 'same'])
    expect(result.lines.filter(line => line.kind !== 'added').map(line => line.text).join('')).toBe(left.text)
    expect(result.lines.filter(line => line.kind !== 'removed').map(line => line.text).join('')).toBe(right.text)
    const issue = event({ kind: 'issue', entity: 'issue:1' })
    expect(compareLocal(issue, { ...issue, text: 'update' }).truncated).toBe(false)
    expect(compareLocal(issue, { ...issue, entity: 'issue:2' }).truncated).toBe(true)
    expect(compareLocal(left, { ...right, repoId: '12' }).lines).toEqual([])
  })

  test('same-path patches and snapshots are different representations', () => {
    const file = event({ kind: 'file', path: 'api.ts', entity: 'file:1', text: 'a' })
    expect(compareLocal(file, { ...file, entity: 'file:2', text: 'b' }).lines).toHaveLength(2)
    expect(compareLocal(file, { ...file, path: 'other.ts' }).truncated).toBe(true)
    expect(compareLocal(file, { ...file, entity: 'patch:1' }).truncated).toBe(true)
    expect(compareLocal(file, { ...file, labels: ['binary'] }).lines).toEqual([])
    expect(compareLocal(file, { ...file, labels: ['truncated'] }).truncated).toBe(true)
  })

  test('retains changes after long preambles, marks oversized and high-distance comparisons partial', () => {
    const common = 'same\n'.repeat(300)
    const result = compareLocal({ ...left, text: common + 'old' }, { ...right, text: common + 'new' })
    expect(result.truncated).toBe(true)
    expect(result.lines.at(-1)).toEqual({ kind: 'added', text: 'new' })
    const giant = compareLocal({ ...left, text: 'a' + '😀'.repeat(20_000) }, right)
    expect(giant.truncated).toBe(true)
    expect(giant.lines.every(line => line.text.length <= 1024 && line.text.isWellFormed())).toBe(true)
    expect(compareLocal({ ...left, text: 'a\n'.repeat(2_000) }, { ...right, text: 'b\n'.repeat(2_000) }).truncated).toBe(true)
  })
})
