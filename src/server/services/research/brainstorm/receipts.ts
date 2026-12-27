import { Database } from 'bun:sqlite'
import { closeSync, existsSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { createWorkflowRunId } from '../../../../utils/workflows/paths.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { LOCAL_INDEX_BUSY_TIMEOUT_MS, prepareManagedDatabasePath } from '../../localIndex/managedDatabasePath.js'
import { fingerprint } from './artifacts.js'
import { recoverUsage } from './budget.js'
import type { RunInput, RunStatus, RunView, Stage, Usage } from './contracts.js'

const filename = 'brainstorm-receipts.sqlite'
type Row = Usage & RunInput['budget'] & {
  runId: string
  owner: string
  intent: string
  binding: string
  evidence: string | null
  lease: string
  deadline: number
  status: RunStatus
  stage: Stage
  revision: number
}

export function receiptPath(home = getClaudeConfigHomeDir()) {
  return join(home, 'cloudspire', 'db', filename)
}

function version(db: Database) {
  return db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
}

/** Receipts contain no question, snippets, labels, model output, tokens of authority or session paths. */
export function migrateReceipts(db: Database, path: string) {
  const previous = version(db)
  if (previous === 2) return
  if (previous > 2 || (previous === 0 && db.query("SELECT 1 FROM sqlite_master WHERE type='table'").get())) {
    throw new Error('Unsupported receipt store')
  }
  if (previous === 1 && path !== ':memory:') {
    const backup = path + '.v1.backup'
    prepareManagedDatabasePath({ databasePath: backup, filename: filename + '.v1.backup' })
    if (!existsSync(backup)) db.query('VACUUM INTO ?').run(backup)
  }
  db.transaction(() => {
    if (version(db) !== previous) throw Error('Concurrent migration')
    if (!previous) db.exec(`
      CREATE TABLE runs(
        runId TEXT PRIMARY KEY, owner TEXT NOT NULL, requestKey TEXT NOT NULL UNIQUE,
        intent TEXT NOT NULL, binding TEXT NOT NULL, lease TEXT NOT NULL, deadline INTEGER NOT NULL,
        status TEXT NOT NULL, stage TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
        calls INTEGER NOT NULL, tokens INTEGER NOT NULL, concurrency INTEGER NOT NULL, seconds INTEGER NOT NULL,
        modelCalls INTEGER NOT NULL DEFAULT 0, modelTokens INTEGER NOT NULL DEFAULT 0,
        reservedTokens INTEGER NOT NULL DEFAULT 0, contextTokens INTEGER NOT NULL DEFAULT 0,
        inputTokens INTEGER NOT NULL DEFAULT 0, outputTokens INTEGER NOT NULL DEFAULT 0,
        unreported INTEGER NOT NULL DEFAULT 0, networkRequests INTEGER NOT NULL DEFAULT 0,
        replayed INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX by_owner ON runs(owner,deadline);
    `)
    // V1 did not pin the selected evidence set. Never continue its unfinished attempts.
    db.exec(`
      ALTER TABLE runs ADD COLUMN evidence TEXT;
      UPDATE runs SET status='revoked' WHERE status IN ('running','stopped','failed');
      CREATE TABLE commands(requestKey TEXT PRIMARY KEY, intent TEXT NOT NULL);
      PRAGMA user_version = 2;
    `)
  }).immediate()
}

function conflict(): never {
  throw ApiError.conflict('Run changed')
}

export function receiptView(row: Row): RunView {
  const { runId, stage, revision, calls, tokens, concurrency, seconds, modelCalls, modelTokens,
    reservedTokens, contextTokens, inputTokens, outputTokens, unreported, networkRequests, replayed } = row
  const status = row.status === 'running' ? 'stopped' : row.status
  const unfinished = status === 'stopped' || status === 'failed'
  const expired = row.deadline <= Date.now()
  return {
    version: 1, runId, workflowRunId: runId, stage, status, revision, restoreRequired: unfinished && !expired,
    budget: { calls, tokens, concurrency, seconds }, coverage: [],
    reasons: unfinished ? [expired ? 'deadline' : 'interrupted'] : [],
    usage: recoverUsage({ modelCalls, modelTokens, reservedTokens, contextTokens, inputTokens,
      outputTokens, unreported, networkRequests, replayed }),
  }
}

export class Receipts {
  private readonly db: Database

  constructor(home = getClaudeConfigHomeDir()) {
    const path = home === ':memory:' ? home : receiptPath(home)
    if (home !== ':memory:') {
      prepareManagedDatabasePath({ databasePath: path, filename, scope: home })
      if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600))
    }
    this.db = new Database(path, { strict: true })
    try {
      this.db.exec('PRAGMA busy_timeout=' + LOCAL_INDEX_BUSY_TIMEOUT_MS + '; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON')
      migrateReceipts(this.db, path)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close() { this.db.close() }

  get(owner: string, runId: string) {
    const row = this.db.query<Row, [string, string]>('SELECT * FROM runs WHERE owner=? AND runId=?').get(owner, runId)
    if (!row) throw ApiError.notFound('Unknown run')
    return row
  }

  recent(owner: string) {
    return this.db.query<Row, [string]>(
      "SELECT * FROM runs WHERE owner=? AND status IN ('running','stopped','failed') ORDER BY rowid DESC LIMIT 12",
    ).all(owner).map(receiptView).filter(view => view.restoreRequired)
  }

  create(owner: string, principal: string, input: RunInput, binding: string, available = true) {
    const key = fingerprint(principal, input.requestId)
    const intent = fingerprint(owner, input)
    const { calls, tokens, concurrency, seconds } = input.budget
    return this.db.transaction(() => {
      const existing = this.db.query<Row, [string]>('SELECT * FROM runs WHERE requestKey=?').get(key)
      if (existing) {
        if (existing.owner !== owner || existing.intent !== intent || existing.binding !== binding) conflict()
        return { row: existing, fresh: false }
      }
      if (!available) throw new ApiError(429, 'Another run is active', 'BUSY')
      const runId = createWorkflowRunId()
      this.db.query(`INSERT INTO runs (runId,owner,requestKey,intent,binding,lease,deadline,status,stage,calls,tokens,concurrency,seconds)
        VALUES (?,?,?,?,?,?,?,'running','scope',?,?,?,?)`).run(
        runId, owner, key, intent, binding, crypto.randomUUID(), Date.now() + seconds * 1000, calls, tokens, concurrency, seconds,
      )
      return { row: this.get(owner, runId), fresh: true }
    }).immediate()
  }

  /** A stale writer loses its lease as part of the same transaction that accepts a resume. */
  resume(owner: string, runId: string, expected: string, requestId: string, intent: string) {
    return this.db.transaction(() => {
      const row = this.get(owner, runId)
      if (row.binding !== expected || row.deadline <= Date.now() ||
        row.status === 'completed' || row.status === 'revoked') conflict()
      if (!this.command(owner, requestId, intent)) return null
      this.db.query("UPDATE runs SET status='running', lease=? WHERE owner=? AND runId=?")
        .run(crypto.randomUUID(), owner, runId)
      return this.get(owner, runId)
    }).immediate()
  }

  replay(owner: string, requestId: string, intent: string) {
    const key = fingerprint(owner, requestId)
    const prior = this.db.query<{ intent: string }, [string]>('SELECT intent FROM commands WHERE requestKey=?').get(key)
    if (prior && prior.intent !== intent) conflict()
    return !!prior
  }

  command(owner: string, requestId: string, intent: string) {
    const key = fingerprint(owner, requestId)
    const result = this.db.query('INSERT OR IGNORE INTO commands VALUES (?,?)').run(key, intent)
    if (result.changes) return true
    if (!this.replay(owner, requestId, intent)) conflict()
    return false
  }

  saveCommand(owner: string, requestId: string, intent: string, next: RunView, lease: string) {
    return this.db.transaction(() => {
      if (!this.command(owner, requestId, intent)) return false
      this.save(next, lease)
      return true
    }).immediate()
  }

  save(view: RunView, lease: string, evidence?: string) {
    const u = view.usage
    // A crash after precharge always consumes the outstanding upper bound at resume.
    const saved = this.db.query(`UPDATE runs SET status=?,stage=?,revision=?,evidence=COALESCE(?,evidence),
      modelCalls=?,modelTokens=?,reservedTokens=?,contextTokens=?,inputTokens=?,outputTokens=?,unreported=?,
      networkRequests=?,replayed=? WHERE runId=? AND lease=?`).run(
      view.status, view.stage, view.revision, evidence ?? null, u.modelCalls, u.modelTokens, u.reservedTokens,
      u.contextTokens, u.inputTokens, u.outputTokens, u.unreported, u.networkRequests, u.replayed, view.runId, lease,
    )
    if (saved.changes !== 1) conflict()
  }
}
