import { expect, test } from 'bun:test'
import { createResearchRun } from '../../../../services/research/run.js'
import { acknowledge, claimNotifications, history, recordDigest } from './digest.js'
import { initialPreferences } from './domain.js'
import { example, identity, now, release, syncFixture } from './github.fixture.js'
import { periodEvents, periods } from './reports.js'
import { createGitHubSource } from './source.js'
import { syncSubscription } from './sync.js'
import type { Preferences } from './types.js'

const day = 86_400_000
const today = '2026-11-22'

function fixture() {
  const { id, store, connection, state, control } = syncFixture()
  const prefs: Preferences = { ...initialPreferences, notify: 'all' }
  const { signal } = control
  state.releases = []
  state.tags = []
  let edition = 0
  async function append(time: number, count = 1, subscriptionId = id) {
    state.time = time
    for (let i = 0; i < count; i++) state.releases.push(release(++edition))
    const report = await syncSubscription({
      connection, store, subscriptionId, signal, guard: () => signal.throwIfAborted(),
      onComplete: (cursor, sub) => recordDigest(store, sub, cursor, prefs, time),
    })
    expect(report.complete).toBeTrue()
  }
  return { id, store, signal, state, append, prefs }
}

test('local midnight, the repeated DST hour and Monday use the period saved at scan completion', async () => {
  const { id, store, append, prefs } = fixture()
  try {
    prefs.zone = 'America/New_York'
    await append(Date.parse('2026-11-01T03:59:00Z'))
    await append(Date.parse('2026-11-01T04:00:00Z'))
    await append(Date.parse('2026-11-01T05:30:00Z'))
    await append(Date.parse('2026-11-01T06:30:00Z'))
    prefs.digest = 'weekly'
    await append(Date.parse('2026-11-02T04:59:00Z'))
    await append(Date.parse('2026-11-02T05:00:00Z'))
    prefs.zone = 'Asia/Kathmandu'
    expect(periods(store, id).map(row => [row.id, row.count, row.important])).toEqual([
      ['2026-11-02/7', 1, 1], ['2026-10-26/7', 1, 1], ['2026-11-01', 3, 3], ['2026-10-31', 2, 1],
    ])
    expect(periodEvents(store, id, '2026-11-01').events.map(e => e.quote))
      .toEqual([release(4).body, release(3).body, release(2).body])
    expect(periodEvents(store, id, '2026-11-02/7').events[0]?.quote).toBe(release(6).body)
  } finally { store.close() }
})

test('grouping never mutates individual notification claims or overstates delivery', async () => {
  const { id, store, append, prefs } = fixture()
  try {
    const report = () => periods(store, id)[0]!
    const claim = () => claimNotifications(store, prefs, now + 3, now)
    await append(now)
    expect(report().delivery).toBe('pending')
    const first = claim()[0]!
    await append(now + 1)
    expect(report().delivery).toBe('unconfirmed')
    acknowledge(store, first.id)
    expect(report().delivery).toBe('pending')
    const second = claim()[0]!
    expect(second.id).not.toBe(first.id)
    acknowledge(store, second.id)
    expect(report().delivery).toBe('accepted')
    prefs.notify = 'off'
    await append(now + 2)
    const snapshot = history(store, id)
    const changes = store.db.query('SELECT total_changes() AS n')
    const before = changes.get()
    expect(report()).toMatchObject({
      id: today, period: today, subscriptionId: id, created: now + 2,
      count: 4, important: 3, incomplete: false, delivery: 'silent',
    })
    expect(periodEvents(store, id, today)).toMatchObject({ incomplete: false, more: false })
    expect(changes.get()).toEqual(before)
    expect(history(store, id)).toEqual(snapshot)
    expect(snapshot.map(d => d.delivery)).toEqual(['silent', 'accepted', 'accepted'])
    expect(claim()).toEqual([])
  } finally { store.close() }
})

test('a 20-period page is independent of batch count and supports stable older pages', async () => {
  const { id, store, append } = fixture()
  try {
    for (let i = 0; i < 22; i++) await append(now + i * day)
    await append(now + 21 * day + 1)
    const first = periods(store, id)
    const second = periods(store, id, 20)
    expect([first.length, second.length, periods(store, id, 40).length]).toEqual([20, 2, 0])
    expect(first[0]?.count).toBe(2)
    expect(new Set([...first, ...second].map(row => row.period)).size).toBe(22)
    expect(second[1]?.period).toBe(today)
    expect(periodEvents(store, id, today).events).toHaveLength(2)
    expect(() => periods(store, id, -1)).toThrow()
    expect(() => periodEvents(store, id, today, 0.5)).toThrow()
    expect(() => periodEvents(store, id, today, 100_001)).toThrow()
    expect(() => periodEvents(store, id, '2026-11-21')).toThrow()
  } finally { store.close() }
})

test('equal-time batches page by 24 distinct references and resolve to their original remote text', async () => {
  const { id, store, append, signal } = fixture()
  try {
    for (const size of [18, 17, 15]) await append(now, size)
    const pages = [0, 24, 48].map(offset => periodEvents(store, id, today, offset))
    expect(pages.map(p => [p.events.length, p.more, p.incomplete]))
      .toEqual([[24, true, false], [24, true, false], [3, false, false]])
    const ids = pages.flatMap(page => page.events.map(event => event.id))
    expect(new Set(ids).size).toBe(51)
    expect(ids).toEqual(history(store, id).flatMap(batch => batch.ids))
    expect(periods(store, id)[0]).toMatchObject({ ids: ids.slice(0, 24), count: 51, important: 50, incomplete: true })
    const { scopeId } = identity
    const github = createGitHubSource({
      scopeId, grantId: 'report', selected: [store.get(id)], reader: store, canRead: key => key === id,
    })
    const run = createResearchRun({ scopeId, signal, selection: { version: 1, github: true }, sources: { github } })
    for (const { events } of pages) {
      const event = events[0]!
      expect(await run.resolve('github', event.ref)).toMatchObject({ status: 'verified', quote: event.quote })
    }
  } finally { store.close() }
})

test('missing and repeated references do not consume page slots or shift the next page', async () => {
  const { id, store, append } = fixture()
  try {
    await append(now, 20)
    await append(now + 1, 10)
    const [latest, earlier] = history(store, id)
    const missing = latest!.ids[2]!
    const duplicate = latest!.ids[1]!
    const ids = [duplicate, ...latest!.ids.slice(1)]
    store.db.query('UPDATE digests SET ids=? WHERE id=?').run(JSON.stringify(ids), latest!.id)
    store.db.query('DELETE FROM events WHERE source=? AND id=?').run(id, missing)
    const first = periodEvents(store, id, today)
    const next = periodEvents(store, id, today, 24)
    expect(first).toMatchObject({ incomplete: true, more: true })
    expect(next).toMatchObject({ incomplete: true, more: false })
    expect([first.events.length, next.events.length]).toEqual([24, 5])
    expect([...first.events, ...next.events].map(e => e.id))
      .toEqual([...new Set([...ids, ...earlier!.ids])].filter(key => key !== missing))
  } finally { store.close() }
})

test('a sampled batch retains its real total and cannot invent extra links from the same timestamp', async () => {
  const { id, store, append } = fixture()
  try {
    await append(now, 50)
    expect(periods(store, id)[0]).toMatchObject({ count: 51, important: 50, incomplete: true })
    const page = periodEvents(store, id, today)
    expect(page.events).toHaveLength(24)
    expect(page).toMatchObject({ incomplete: true, more: false })
    expect(periodEvents(store, id, today, 24)).toEqual({ events: [], incomplete: true, more: false })
  } finally { store.close() }
})

test('a missing event cannot borrow another source’s copy or turn an unlisted marker into a quote', async () => {
  const { id, store, state, append } = fixture()
  try {
    await append(now)
    const { id: other } = store.change('second', { action: 'follow', target: { ...example, detail: release(1).tag_name } })
    await append(now, 0, other)
    const first = store.events(id, { kind: 'release', limit: 1 })[0]!
    expect(store.event(other, first.id)?.text).toBe(first.text)
    state.releases = []
    await append(now + 1)
    expect(store.events(id, { limit: 10 }).some(e => e.labels.includes('unlisted'))).toBeTrue()
    store.db.query('DELETE FROM events WHERE source=? AND id=?').run(id, first.id)
    const page = periodEvents(store, id, today)
    expect(page).toMatchObject({ incomplete: true, more: false })
    expect(page.events.map(e => e.quote)).toEqual([release(2).body, state.repository.description])
    expect(periods(store, id)[0]).toMatchObject({ incomplete: true, count: 4, ids: page.events.map(e => e.id) })
    expect(periodEvents(store, other, today).events.map(e => e.quote)).toContain(first.text)
    store.change('pause', { action: 'pause', subscriptionId: id })
    store.stop(store.get(other), 'revoked')
    for (const key of [id, other]) {
      expect(() => periods(store, key)).toThrow()
      expect(() => periodEvents(store, key, today)).toThrow()
    }
  } finally { store.close() }
})
