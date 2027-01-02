import { afterEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SEARCH_CONTENT_SCHEMA_UNSUPPORTED,
  SEARCH_CONTENT_SCHEMA_VERSION,
  UnsupportedSearchContentSchemaError,
  assertSearchContentSchemaHealthy,
  assertSearchContentSchemaSupported,
  migrateSearchContentDatabase,
} from './searchContentMigrations.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(path =>
    rm(path, { recursive: true, force: true }),
  ))
})

async function databasePath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cloudspire-search-schema-'))
  tempDirs.push(root)
  return join(root, 'search-index-v1.sqlite')
}

describe('search content migrations', () => {
  it('creates the disposable source, document, readiness, and trigram FTS schema', async () => {
    const database = new Database(await databasePath())
    try {
      migrateSearchContentDatabase(database)

      expect(database.query<{ user_version: number }, []>(
        'PRAGMA user_version',
      ).get()?.user_version).toBe(SEARCH_CONTENT_SCHEMA_VERSION)
      const tables = database.query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name",
      ).all().map(row => row.name)
      expect(tables).toContain('search_sources')
      expect(tables).toContain('search_documents')
      expect(tables).toContain('search_documents_fts')
      expect(tables).toContain('search_backfill_state')

      database.exec(`
        INSERT INTO search_sources (
          path, project_path, owner_session_id, owner_transcript_path,
          modified_at_ms, size_bytes, mtime_ms, file_identity, fingerprint,
          indexed_bytes, indexed_lines, parser_version, state,
          last_error_code, updated_at_ms
        ) VALUES (
          '/nested/agent.jsonl', '-project', 'owner', '/project/owner.jsonl',
          10, 20, 10, '1:2', 'fingerprint', 20, 1, 1, 'ready', NULL, 10
        );
        INSERT INTO search_documents (
          source_path, jsonl_line, byte_start, byte_length, segment_index,
          role, message_id, timestamp, body, normalized_body
        ) VALUES (
          '/nested/agent.jsonl', 1, 0, 20, 0,
          'user', 'message-1', NULL, 'Alpha needle Omega', 'alpha needle omega'
        );
      `)

      expect(database.query<{ rowid: number }, [string]>(
        'SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH ?',
      ).all('"needle"')).toHaveLength(1)
    } finally {
      database.close(true)
    }
  })

  it('upgrades populated v1 sources without rewriting their FTS rows or readiness', async () => {
    const database = new Database(await databasePath())
    try {
      migrateSearchContentDatabase(database)
      database.exec(`
        DROP TABLE IF EXISTS search_document_terms;
        DROP INDEX IF EXISTS search_documents_tail_idx;
        PRAGMA user_version = 1;
        INSERT INTO search_sources VALUES (
          'a', 'p', 'owner', 'a', 10, 100, 10, NULL, 'v1', 100, 2, 1, 'ready', NULL, 10
        );
        INSERT INTO search_documents VALUES
          (41, 'a', 1, 0, 50, 0, 'user', NULL, NULL, '气象台', '气象台'),
          (42, 'a', 2, 50, 50, 0, 'assistant', NULL, NULL, '气象', '气象');
        INSERT INTO search_backfill_state VALUES ('p', 'ready', 7, 1, 1, 0, NULL, 10);
      `)
      migrateSearchContentDatabase(database)
      migrateSearchContentDatabase(database)
      expect(database.query('PRAGMA user_version').get()).toEqual({ user_version: SEARCH_CONTENT_SCHEMA_VERSION })
      expect(database.query("SELECT state, generation FROM search_backfill_state WHERE scope = 'p'").get())
        .toEqual({ state: 'ready', generation: 7 })
      expect(database.query("SELECT doc FROM search_document_terms WHERE term = '气象台'").all())
        .toEqual([{ doc: 41 }])
      expect(database.query("SELECT id FROM search_documents INDEXED BY search_documents_tail_idx WHERE normalized_body = '气象'").all())
        .toEqual([{ id: 42 }])
      expect(database.query("SELECT path FROM search_sources INDEXED BY search_sources_state_modified_idx WHERE state = 'ready'").all())
        .toEqual([{ path: 'a' }])
    } finally {
      database.close(true)
    }
  })

  it('upgrades populated v2 projections to v3 with the ordered state-modified index', async () => {
    const database = new Database(await databasePath())
    try {
      migrateSearchContentDatabase(database)
      database.exec(`
        DROP INDEX IF EXISTS search_sources_state_modified_idx;
        PRAGMA user_version = 2;
        INSERT INTO search_sources VALUES (
          'b', 'p', 'owner-b', 'b', 20, 100, 20, NULL, 'v2', 100, 1, 1, 'ready', NULL, 20
        );
        INSERT INTO search_documents VALUES
          (51, 'b', 1, 0, 50, 0, 'user', NULL, NULL, '站点实况', '站点实况');
        INSERT INTO search_backfill_state VALUES ('p', 'ready', 9, 1, 1, 0, NULL, 20);
      `)
      migrateSearchContentDatabase(database)
      assertSearchContentSchemaHealthy(database)
      expect(database.query('PRAGMA user_version').get()).toEqual({ user_version: SEARCH_CONTENT_SCHEMA_VERSION })
      expect(database.query("SELECT path FROM search_sources INDEXED BY search_sources_state_modified_idx WHERE state = 'ready'").all())
        .toEqual([{ path: 'b' }])
      expect(database.query("SELECT state, generation FROM search_backfill_state WHERE scope = 'p'").get())
        .toEqual({ state: 'ready', generation: 9 })
    } finally {
      database.close(true)
    }
  })

  it('keeps the vocabulary connection-local and tolerates SQLite builds without fts5vocab', async () => {
    const database = new Database(await databasePath())
    try {
      const exec = database.exec.bind(database)
      database.exec = (sql: string) => {
        if (sql.includes('fts5vocab')) throw new Error('no such module: fts5vocab')
        return exec(sql)
      }
      migrateSearchContentDatabase(database)
      assertSearchContentSchemaHealthy(database)
      expect(database.query("SELECT name FROM sqlite_temp_master WHERE name = 'search_document_terms'").get()).toBeNull()
      database.exec = exec
      migrateSearchContentDatabase(database)
      expect(database.query("SELECT name FROM sqlite_temp_master WHERE name = 'search_document_terms'").get())
        .toEqual({ name: 'search_document_terms' })
      expect(database.query("SELECT name FROM sqlite_master WHERE name = 'search_document_terms'").get()).toBeNull()
    } finally {
      database.close(true)
    }
  })

  it('opens an earlier v2 projection that already had a persistent vocabulary', async () => {
    const path = await databasePath()
    const previous = new Database(path)
    try {
      migrateSearchContentDatabase(previous)
      previous.exec(`
        CREATE VIRTUAL TABLE main.search_document_terms USING fts5vocab(search_documents_fts, instance);
        INSERT INTO search_sources VALUES (
          'a', 'p', 'owner', 'a', 10, 100, 10, NULL, 'v2', 100, 1, 1, 'ready', NULL, 10
        );
        INSERT INTO search_documents VALUES
          (19, 'a', 1, 0, 50, 0, 'user', NULL, NULL, '风切变', '风切变');
      `)
    } finally {
      previous.close(true)
    }
    const current = new Database(path)
    try {
      migrateSearchContentDatabase(current)
      assertSearchContentSchemaHealthy(current)
      for (const schema of ['main', 'temp']) {
        expect(current.query(`SELECT doc FROM ${schema}.search_document_terms WHERE term = '风切变'`).all())
          .toEqual([{ doc: 19 }])
      }
    } finally {
      current.close(true)
    }
  })

  it('rolls back a failed upgrade without changing the old version, text, or readiness', async () => {
    const database = new Database(await databasePath())
    try {
      migrateSearchContentDatabase(database)
      database.exec(`
        DROP TABLE search_document_terms;
        DROP INDEX search_documents_tail_idx;
        PRAGMA user_version = 1;
        INSERT INTO search_sources VALUES (
          'a', 'p', 'owner', 'a', 10, 100, 10, NULL, 'v1', 100, 1, 1, 'ready', NULL, 10
        );
        INSERT INTO search_documents VALUES
          (8, 'a', 1, 0, 50, 0, 'user', NULL, NULL, '锋面位置', '锋面位置');
        INSERT INTO search_backfill_state VALUES ('p', 'ready', 7, 1, 1, 0, NULL, 10);
      `)
      const exec = database.exec.bind(database)
      database.exec = (sql: string) => {
        if (sql.includes('PRAGMA user_version =')) throw new Error('disk full')
        return exec(sql)
      }
      expect(() => migrateSearchContentDatabase(database)).toThrow('disk full')
      database.exec = exec
      expect(database.query('PRAGMA user_version').get()).toEqual({ user_version: 1 })
      expect(database.query("SELECT name FROM sqlite_master WHERE name = 'search_documents_tail_idx'").get()).toBeNull()
      expect(database.query("SELECT rowid FROM search_documents_fts WHERE search_documents_fts MATCH '锋面位置'").all())
        .toEqual([{ rowid: 8 }])
      expect(database.query("SELECT state, generation FROM search_backfill_state WHERE scope = 'p'").get())
        .toEqual({ state: 'ready', generation: 7 })
      migrateSearchContentDatabase(database)
      assertSearchContentSchemaHealthy(database)
    } finally {
      database.close(true)
    }
  })

  it('rejects a newer schema without mutating it', async () => {
    const database = new Database(await databasePath())
    try {
      database.exec(`PRAGMA user_version = ${SEARCH_CONTENT_SCHEMA_VERSION + 1}`)

      expect(() => assertSearchContentSchemaSupported(database)).toThrow(
        UnsupportedSearchContentSchemaError,
      )
      try {
        assertSearchContentSchemaSupported(database)
      } catch (error) {
        expect((error as UnsupportedSearchContentSchemaError).code).toBe(
          SEARCH_CONTENT_SCHEMA_UNSUPPORTED,
        )
      }
      expect(database.query<{ user_version: number }, []>(
        'PRAGMA user_version',
      ).get()?.user_version).toBe(SEARCH_CONTENT_SCHEMA_VERSION + 1)
    } finally {
      database.close(true)
    }
  })
})
