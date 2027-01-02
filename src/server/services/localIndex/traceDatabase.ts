import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { getCloudspireDir, getClaudeConfigHomeDir } from '../../../utils/envUtils.js'
import {
  LOCAL_INDEX_BUSY_TIMEOUT_MS,
  prepareManagedDatabasePath,
} from './managedDatabasePath.js'
import {
  assertTraceIndexSchemaSupported,
  migrateTraceIndexDatabase,
} from './traceMigrations.js'

export type TraceIndexBinding = bigint | boolean | number | string | null | Uint8Array

export type TraceIndexReadOperation = {
  get<T>(sql: string, ...bindings: TraceIndexBinding[]): T | null
  all<T>(sql: string, ...bindings: TraceIndexBinding[]): T[]
}

export type TraceIndexWriteOperation = TraceIndexReadOperation & {
  run(sql: string, ...bindings: TraceIndexBinding[]): {
    changes: number
    lastInsertRowid: bigint | number
  }
  exec(sql: string): void
}

export type TraceIndexDatabase = {
  read<T>(operation: (database: TraceIndexReadOperation) => T): T
  write<T>(operation: (database: TraceIndexWriteOperation) => T): T
  transaction<T>(operation: (database: TraceIndexWriteOperation) => T): T
  shrinkMemory(): void
  close(): void
}

type OwnedStatement = {
  finalize(): void
  get(...bindings: TraceIndexBinding[]): unknown
  all(...bindings: TraceIndexBinding[]): unknown[]
  run(...bindings: TraceIndexBinding[]): {
    changes: number
    lastInsertRowid: bigint | number
  }
}

export function getTraceIndexDatabasePath(): string {
  return join(getCloudspireDir(), 'db', 'trace-index-v1.sqlite')
}

const MAX_CACHED_STATEMENTS = 128

function configureConnection(database: Database): void {
  database.exec(`PRAGMA busy_timeout = ${LOCAL_INDEX_BUSY_TIMEOUT_MS}`)
  database.exec('PRAGMA journal_mode = WAL')
  database.exec('PRAGMA synchronous = NORMAL')
  database.exec('PRAGMA foreign_keys = ON')
  database.exec('PRAGMA cache_size = -2048')
  database.exec('PRAGMA temp_store = FILE')
  database.exec('PRAGMA wal_autocheckpoint = 1000')
  database.exec(`PRAGMA journal_size_limit = ${8 * 1024 * 1024}`)
}

export function openTraceIndexDatabase(options?: {
  path?: string
  scope?: string
  customStorage?: boolean
}): TraceIndexDatabase {
  const databasePath = options?.path ?? getTraceIndexDatabasePath()
  prepareManagedDatabasePath({
    databasePath,
    filename: options?.customStorage ? 'trace-storage-index-v1.sqlite' : 'trace-index-v1.sqlite',
    scope: options?.scope ?? (options?.path ? undefined : getClaudeConfigHomeDir()),
  })
  const database = new Database(databasePath)

  try {
    assertTraceIndexSchemaSupported(database)
    configureConnection(database)
    migrateTraceIndexDatabase(database)
  } catch (error) {
    database.clearQueryCache()
    database.close(true)
    throw error
  }

  const statements = new Map<string, OwnedStatement>()
  let closed = false
  let transactionDepth = 0

  const assertOpen = () => {
    if (closed) throw new Error('Trace index database is closed')
  }
  const statement = (sql: string): OwnedStatement => {
    const cached = statements.get(sql)
    if (cached) {
      statements.delete(sql)
      statements.set(sql, cached)
      return cached
    }
    const created = database.query(sql) as unknown as OwnedStatement
    statements.set(sql, created)
    while (statements.size > MAX_CACHED_STATEMENTS) {
      const oldestKey = statements.keys().next().value
      if (oldestKey === undefined) break
      const oldest = statements.get(oldestKey)
      statements.delete(oldestKey)
      oldest?.finalize()
    }
    return created
  }
  const readOperation = (): TraceIndexReadOperation => ({
    get<T>(sql: string, ...bindings: TraceIndexBinding[]): T | null {
      assertOpen()
      return statement(sql).get(...bindings) as T | null
    },
    all<T>(sql: string, ...bindings: TraceIndexBinding[]): T[] {
      assertOpen()
      return statement(sql).all(...bindings) as T[]
    },
  })
  const writeOperation = (): TraceIndexWriteOperation => ({
    ...readOperation(),
    run(sql: string, ...bindings: TraceIndexBinding[]) {
      assertOpen()
      return statement(sql).run(...bindings)
    },
    exec(sql: string) {
      assertOpen()
      database.exec(sql)
    },
  })

  return {
    read: operation => {
      assertOpen()
      return operation(readOperation())
    },
    write: operation => {
      assertOpen()
      return operation(writeOperation())
    },
    transaction: operation => {
      assertOpen()
      if (transactionDepth > 0) {
        throw new Error('Trace index transactions cannot be nested')
      }
      transactionDepth += 1
      try {
        database.exec('BEGIN IMMEDIATE')
        try {
          const result = operation(writeOperation())
          if (result && typeof (result as { then?: unknown }).then === 'function') {
            throw new Error('Trace index transactions must be synchronous')
          }
          database.exec('COMMIT')
          return result
        } catch (error) {
          try {
            database.exec('ROLLBACK')
          } catch {
            // Preserve the original transaction failure.
          }
          throw error
        }
      } finally {
        transactionDepth -= 1
      }
    },
    shrinkMemory() {
      if (closed || transactionDepth > 0) return
      for (const stmt of statements.values()) stmt.finalize()
      statements.clear()
      database.clearQueryCache()
      try {
        database.exec('PRAGMA wal_checkpoint(PASSIVE)')
        database.exec('PRAGMA shrink_memory')
      } catch {
        // Best-effort idle memory shrink; ignore transient busy states.
      }
    },
    close() {
      if (closed) return
      // Bun may evict a query from its internal cache while our cache still owns
      // it. Finalize every owned statement before the strict SQLite close.
      for (const statement of statements.values()) statement.finalize()
      statements.clear()
      database.clearQueryCache()
      database.close(true)
      closed = true
    },
  }
}
