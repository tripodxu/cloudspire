import { Database } from 'bun:sqlite'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { getCloudspireDir, getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { LOCAL_INDEX_BUSY_TIMEOUT_MS, prepareManagedDatabasePath } from '../../localIndex/managedDatabasePath.js'
import { hash, unavailable } from './domain.js'

export type Identity = { scopeId: string; projectKey?: string; host: string; principal: string; visibility: 'public' | 'private' }

export function databasePath(identity: Identity): string {
  const { scopeId, projectKey, host, principal, visibility } = identity
  const directory = projectKey ?? scopeId
  if (!/^project-[a-f0-9]{64}$/.test(directory) || (projectKey && scopeId !== hash(getClaudeConfigHomeDir(), projectKey))) unavailable()
  return join(getCloudspireDir(), 'research', 'v1', directory, 'github', hash(host, principal, visibility), 'tracking.sqlite')
}

function prepare(path: string, create: boolean): boolean {
  const root = getClaudeConfigHomeDir()
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!existsSync(root)) return false
  const trust = realpathSync(root)
  let current = root
  for (const part of relative(root, dirname(path)).split(sep)) {
    if (!part || part === '..') unavailable()
    current = join(current, part)
    if (!existsSync(current)) {
      if (!create) return false
      mkdirSync(current, { mode: 0o700 })
    }
    const stat = lstatSync(current)
    const child = relative(trust, realpathSync(current))
    if (!stat.isDirectory() || stat.isSymbolicLink() || child.startsWith('..')) unavailable()
  }
  // Reuse LocalIndex's link and hard-link checks for the entire SQLite family.
  prepareManagedDatabasePath({ databasePath: path, filename: 'tracking.sqlite' })
  if (!existsSync(path)) {
    if (!create) return false
    closeSync(openSync(path, 'wx', 0o600))
  }
  return true
}

const schema = 3

export function migrateGitHubDatabase(db: Database, path: string) {
  const version = () => db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
  const previous = version()
  if (previous > schema) unavailable()
  if (previous === schema) return
  if (previous === 0 && db.query("SELECT 1 FROM sqlite_master WHERE type='table'").get()) unavailable()
  if (previous === 1 && path !== ':memory:') {
    const backup = path + '.v1.backup'
    prepareManagedDatabasePath({ databasePath: backup, filename: 'tracking.sqlite.v1.backup' })
    if (!existsSync(backup)) {
      db.query('VACUUM INTO ?').run(backup)
      chmodSync(backup, 0o600)
    }
  }
  db.transaction(() => {
    if (version() !== previous) unavailable()
    if (!previous) db.exec(`
      CREATE TABLE subscriptions (
        id TEXT PRIMARY KEY, targetKey TEXT NOT NULL UNIQUE, target TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
      );
    `)
    // V1 had local follows only. A migration never grants a network, model or schedule permission.
    if (previous < 2) db.exec(`
      ALTER TABLE subscriptions ADD COLUMN frozen INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE subscriptions ADD COLUMN repo TEXT;
      ALTER TABLE subscriptions ADD COLUMN repoId TEXT;
      ALTER TABLE subscriptions ADD COLUMN head TEXT;
      ALTER TABLE subscriptions ADD COLUMN lastAttempt INTEGER;
      ALTER TABLE subscriptions ADD COLUMN lastSuccess INTEGER;
      ALTER TABLE subscriptions ADD COLUMN gaps TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE subscriptions ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE subscriptions ADD COLUMN checkpoint TEXT;
      ALTER TABLE subscriptions ADD COLUMN digestSeq INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE partition (identity TEXT PRIMARY KEY, untilMs INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE receipts (id TEXT PRIMARY KEY, inputHash TEXT NOT NULL, result TEXT NOT NULL);
      CREATE TABLE pages (
        source TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
        cacheKey TEXT NOT NULL, validator TEXT NOT NULL, used INTEGER NOT NULL,
        PRIMARY KEY (source, cacheKey)
      );
      CREATE TABLE events (
        seq INTEGER PRIMARY KEY, source TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
        id TEXT NOT NULL, entity TEXT NOT NULL, at INTEGER NOT NULL, seen INTEGER NOT NULL,
        revision TEXT NOT NULL, body TEXT NOT NULL, details TEXT NOT NULL,
        UNIQUE(source, id)
      );
      CREATE INDEX pending_events ON events(source, seq);
      CREATE INDEX timeline ON events(source, at DESC, id);
      CREATE INDEX revisions ON events(source, entity, seq DESC);
      CREATE TABLE listed (
        source TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
        entity TEXT NOT NULL, cycle TEXT NOT NULL, PRIMARY KEY (source, entity)
      );
      CREATE TABLE digests (
        id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
        period TEXT NOT NULL, created INTEGER NOT NULL, count INTEGER NOT NULL,
        important INTEGER NOT NULL, delivery TEXT NOT NULL, incomplete INTEGER NOT NULL, ids TEXT NOT NULL
      );
      CREATE INDEX history ON digests(source, created DESC);
      CREATE INDEX report_period ON digests(source, period, created DESC, id);
    `)
    // V3 is additive. Old events keep their original revision and unknown
    // ancestry. A later observation may supply their links without duplicating
    // the event, raising a new notification or changing any saved reference.
    db.exec(`
      CREATE TABLE IF NOT EXISTS commit_links (
        source TEXT NOT NULL, id TEXT NOT NULL, parents TEXT, login TEXT,
        checksum TEXT NOT NULL,
        PRIMARY KEY (source, id),
        FOREIGN KEY (source, id) REFERENCES events(source, id) ON DELETE CASCADE
      );
      PRAGMA user_version=3;
    `)
  }).immediate()
}

export function openDatabase(identity: Identity, create: boolean): Database {
  const target = databasePath(identity)
  const path = prepare(target, create) ? target : ':memory:'
  const db = new Database(path, { strict: true })
  try {
    db.exec(`PRAGMA busy_timeout = ${LOCAL_INDEX_BUSY_TIMEOUT_MS}; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF`)
    migrateGitHubDatabase(db, path)
    const key = hash(identity.scopeId, identity.host, identity.principal, identity.visibility)
    const row = db.query<{ identity: string }, []>('SELECT identity FROM partition').get()
    if (row && row.identity !== key) unavailable()
    if (!row) db.query('INSERT INTO partition(identity) VALUES(?)').run(key)
    db.exec('PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA cache_size=-2048')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
