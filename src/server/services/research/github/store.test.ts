import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { databasePath, migrateGitHubDatabase, openDatabase } from './database.js'
import { acknowledge, claimNotifications, history, inQuietHours, periodFor, recordDigest } from './digest.js'
import { changeSchema, initialPreferences, targetSchema } from './domain.js'
import { GitHubStore } from './store.js'
import { syncSubscription } from './sync.js'
import { commit, example, identity, now, syncFixture } from './github.fixture.js'

let home: string
let old: string | undefined
beforeEach(() => {
  old = process.env.CLAUDE_CONFIG_DIR
  home = mkdtempSync(join(tmpdir(), 'cs-github-'))
  process.env.CLAUDE_CONFIG_DIR = home
})
afterEach(() => {
  if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = old
  rmSync(home, { force: true, recursive: true })
})

test('a follow command needs the whole target and preserves case-sensitive file paths', () => {
  expect(changeSchema.safeParse({ action: 'follow' }).success).toBeFalse()
  const target = { kind: 'file', value: 'Lab/Repo', detail: 'Src/ReadMe.md' } as const
  const expected = { ...target, value: 'lab/repo' }
  expect(targetSchema.parse(target)).toEqual(expected)
  expect(changeSchema.parse({ action: 'follow', target })).toEqual({ action: 'follow', target: expected })
  expect(changeSchema.safeParse({ action: 'pause', target, subscriptionId: 'id' }).success).toBeFalse()
})

test('no file on empty read, v1 backup, unknown fields retained and unsupported formats untouched', () => {
  const path = databasePath(identity)
  openDatabase(identity, false).close()
  expect(existsSync(path)).toBeFalse()
  const db = openDatabase(identity, true)
  db.exec("DROP TABLE events; DROP TABLE subscriptions; DROP TABLE digests; DROP TABLE listed; DROP TABLE partition; DROP TABLE pages; DROP TABLE receipts")
  db.exec('CREATE TABLE subscriptions(id TEXT PRIMARY KEY,targetKey TEXT UNIQUE,target TEXT,active INTEGER,other TEXT); PRAGMA user_version=1')
  db.query('INSERT INTO subscriptions VALUES(?,?,?,?,?)').run('legacy', 'key', JSON.stringify(example), 0, 'preserved')
  db.close()
  const store = new GitHubStore(openDatabase(identity, false), identity)
  expect(store.get('legacy')).toMatchObject({ target: example, active: false, lastSuccess: null })
  expect(store.db.query('SELECT other FROM subscriptions').get()).toEqual({ other: 'preserved' })
  expect(existsSync(path + '.v1.backup')).toBeTrue()
  const fresh = store.change('new', { action: 'follow', target: { kind: 'topic', value: 'nlp' } })
  expect(store.get(fresh.id, true).active).toBeTrue()
  expect(store.change('same', { action: 'follow', target: example })).toEqual({ id: 'legacy' })
  expect(store.get('legacy').active).toBeFalse()
  migrateGitHubDatabase(store.db, path)
  store.db.exec('PRAGMA user_version=91')
  store.close()
  expect(() => openDatabase(identity, false)).toThrow()
  const preserved = new Database(path, { readonly: true })
  expect(preserved.query('PRAGMA user_version').get()).toEqual({ user_version: 91 })
  preserved.close()
})

test('requests are idempotent, suspensions hide evidence and deletion cascades only to that source', async () => {
  const { store, id, sync } = syncFixture()
  expect(store.change('follow', { action: 'follow', target: example })).toEqual({ id })
  expect(() => store.change('follow', { action: 'pause', subscriptionId: id })).toThrow()
  expect(() => store.change('other', { action: 'follow', target: { kind: 'file', value: 'org/repo', detail: '../x' } })).toThrow()
  await sync()
  const { id: next } = store.change('follow-2', { action: 'follow', target: { kind: 'topic', value: 'code' } })
  store.change('a', { action: 'pause', subscriptionId: id })
  expect(() => store.events(id, { limit: 2 })).toThrow()
  store.change('b', { action: 'resume', subscriptionId: id })
  expect(store.events(id, { limit: 2 })).toHaveLength(2)
  store.change('c', { action: 'unfollow', subscriptionId: id })
  expect(store.list().map(s => s.id)).toEqual([next])
  for (const table of ['events', 'listed', 'pages', 'digests']) expect(store.db.query('SELECT * FROM ' + table).all()).toHaveLength(0)
  store.close()
})

test('v2 events survive the graph migration, gain verified links on replay, and keep their evidence revision', async () => {
  const { store, id, sync } = syncFixture({ ...example, kind: 'repository' })
  try {
    await sync()
    const row = store.events(id, { kind: 'commit', limit: 1 })[0]!
    const count = store.events(id, { limit: 100 }).length
    store.db.exec('DROP TABLE commit_links; ALTER TABLE subscriptions ADD COLUMN extra TEXT; PRAGMA user_version=2')
    store.db.query('UPDATE subscriptions SET extra=?').run('preserved')
    const original = store.get(id)
    migrateGitHubDatabase(store.db, ':memory:')
    migrateGitHubDatabase(store.db, ':memory:')
    expect(store.db.query('PRAGMA user_version').get()).toEqual({ user_version: 3 })
    expect(store.db.query('SELECT extra FROM subscriptions').get()).toEqual({ extra: 'preserved' })
    expect(store.get(id)).toEqual(original)
    expect(store.event(id, row.id)).toEqual(row)
    expect(store.commitLinks(id, [row.id]).size).toBe(0)
    const cursor = store.begin(original, now)
    const links = { parents: [commit.sha.replace(/a/g, 'd')], login: 'author' }
    const { id: _id, revision: _revision, subscriptionId: _source, seen: _seen, ...item } = row
    expect(store.commit(original, {
      cursor, complete: true, items: [item], links: new Map([[row.sha!, links]]),
    }, now)).toBe(0)
    expect(store.commitLinks(id, [row.id]).get(row.id)).toEqual(links)
    expect(store.event(id, row.id)).toEqual(row)
    expect(store.events(id, { limit: 100 })).toHaveLength(count)
    store.db.exec("UPDATE commit_links SET parents='[]'")
    expect(() => store.commitLinks(id, [row.id])).toThrow()
    store.change('unfollow', { action: 'unfollow', subscriptionId: id })
    expect(store.db.query('SELECT * FROM commit_links').all()).toEqual([])
  } finally { store.close() }
})

test('host, account, visibility and project cannot reuse a private cache or a linked database', () => {
  const variants = [identity, { ...identity, principal: 'U1' }, { ...identity, principal: 'U1', visibility: 'private' as const },
    { ...identity, host: 'github.enterprise.tld' }, { ...identity, scopeId: 'project-' + 'b'.repeat(64) }]
  const owner = new GitHubStore(openDatabase(identity, true), identity)
  owner.change('follow', { action: 'follow', target: example })
  owner.close()
  for (const variant of variants.slice(1)) {
    const store = new GitHubStore(openDatabase(variant, false), variant)
    expect(store.list()).toHaveLength(0)
    store.close()
  }
  const alias = join(home, 'alias')
  linkSync(databasePath(identity), alias)
  expect(() => openDatabase(identity, false)).toThrow()
  rmSync(alias)
  writeFileSync(databasePath(identity), 'broken')
  expect(() => openDatabase(identity, true)).toThrow()
})

test('quiet periods, Monday in local time, DST fold, non-hour offset and no duplicate on restart', async () => {
  const prefs = { ...initialPreferences, zone: 'America/New_York', notify: 'important' as const, digest: 'weekly' as const }
  expect(periodFor(prefs, Date.parse('2026-11-02T04:59:00Z'))).toBe('2026-10-26/7')
  expect(periodFor(prefs, Date.parse('2026-11-02T05:00:00Z'))).toBe('2026-11-02/7')
  expect(inQuietHours(prefs, Date.parse('2026-11-01T05:30:00Z'))).toBeTrue()
  expect(inQuietHours(prefs, Date.parse('2026-11-01T06:30:00Z'))).toBeTrue()
  expect(inQuietHours({ ...prefs, zone: 'Asia/Kathmandu' }, Date.parse('2026-11-01T02:15:00Z'))).toBeFalse()
  let store = new GitHubStore(openDatabase(identity, true), identity)
  const { connection, id, control } = syncFixture(example, store)
  const sync = () => syncSubscription({
    connection, store, subscriptionId: id, signal: control.signal, guard() {},
    onComplete: (cursor, sub) => recordDigest(store, sub, cursor, prefs, now),
  })
  expect((await sync()).complete).toBeTrue()
  expect(history(store, id)[0]?.count).toBe(3)
  expect(claimNotifications(store, prefs, now, 0)).toEqual([])
  store.close()
  store = new GitHubStore(openDatabase(identity, false), identity)
  const alerts = claimNotifications(store, prefs, now + 3_600_000, 0)
  expect(alerts).toHaveLength(1)
  store.close()
  store = new GitHubStore(openDatabase(identity, false), identity)
  expect(history(store, id)[0]?.delivery).toBe('unconfirmed')
  expect((await sync()).inserted).toBe(0)
  expect(claimNotifications(store, prefs, now + 3_600_000, 0)).toEqual([])
  acknowledge(store, alerts[0]!.id)
  expect(history(store, id).map(row => row.delivery)).toEqual(['accepted'])
  store.close()
})

test('an aborted SQLite page cannot advance a validator, checkpoint or success watermark', async () => {
  const { id, store, sync } = syncFixture()
  store.db.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON events WHEN NEW.entity LIKE 'release:%'
    BEGIN SELECT RAISE(ABORT,'disk full'); END;`)
  expect((await sync()).complete).toBeFalse()
  expect(store.db.query('SELECT COUNT(*) AS pages FROM pages').get()).toEqual({ pages: 1 })
  expect(store.get(id).lastSuccess).toBeNull()
  store.db.exec('DROP TRIGGER fail_insert')
  expect((await sync()).complete).toBeTrue()
  expect(store.events(id, { limit: 10 })).toHaveLength(3)
  store.close()
})
