import { Database } from 'bun:sqlite'
import type { Stats } from 'node:fs'
import { basename, dirname } from 'node:path'
import { z } from 'zod/v4'
import type { LocalIndexDatabase, LocalIndexReadOperation } from './database.js'
import { prepareManagedDatabasePath } from './managedDatabasePath.js'
import { deserializeSourceFingerprint } from './sourceFingerprint.js'
import { createActivityIndex, type ActivityIndex } from './activityIndex.js'
import type {
  ClaudeCodeStats,
  StatsDateRange,
} from '../../../utils/stats.js'
import type {
  LocalIndexMode,
  LocalIndexStatus,
  PersistedRepositorySession,
  PersistedWorktreeSession,
  SessionListSummary,
  TranscriptEntryLocator,
  TranscriptProjection,
} from './types.js'

export type IndexedSessionRow = {
  transcriptPath: string
  id: string
  title: string
  createdAt: string
  modifiedAt: string
  messageCount: number
  projectPath: string
  workDir: string | null
  agentProfile?: 'standard' | 'lean'
  permissionMode?: string
  runtimeProviderId?: string | null
  runtimeModelId?: string
  effortLevel?: string
  openAIFastMode?: boolean
  repository?: PersistedRepositorySession
  worktreeSession?: PersistedWorktreeSession | null
}

export type SessionIndexPage = {
  sessions: IndexedSessionRow[]
  total: number
}

export type SessionFileMatch = {
  filePath: string
  projectDir: string
}

export type SessionSearchCandidateFilters = {
  project?: string
  modifiedAfterMs?: number
  modifiedBeforeMs?: number
}

export type IndexedSessionSearchCandidate = Pick<
  IndexedSessionRow,
  'transcriptPath' | 'id' | 'title' | 'modifiedAt' | 'projectPath' | 'workDir'
>

export type SessionEntryLocatorPage = {
  source: SessionSourceRecord
  entries: TranscriptEntryLocator[]
}

export interface SessionIndexReader {
  getSessionSuggestionMetadata?(sessionIds: string[]): IndexedSessionRow[] | null
  searchSessionMetadata?(query: string, options?: { limit?: number; offset?: number }): SessionIndexPage | null
  listSessions(options?: {
    project?: string
    limit?: number
    offset?: number
  }): SessionIndexPage
  findSessionFiles(sessionId: string): SessionFileMatch[]
  getSession?(sessionId: string): IndexedSessionRow | null
  findSearchCandidates?(
    filters: SessionSearchCandidateFilters,
  ): IndexedSessionSearchCandidate[] | null
}

export interface LocalIndexGateway extends SessionIndexReader {
  start(): Promise<void>
  stop(): Promise<void>
  getMode(): LocalIndexMode
  getPublicStatus(): LocalIndexStatus
  isSessionScopeReady(): boolean
  /** A file list can reuse an individual summary even when the index cannot own the list. */
  getFileListSummary?: FileListSummaryLookup
  isActivityScopeReady?(): boolean
  getActivityStats?(range: StatsDateRange, now?: Date): ClaudeCodeStats | null
  rebuild(): Promise<LocalIndexStatus>
  updateSessionTitle?(sessionId: string, title: string): boolean
  findSessionEntryByMessageId?(transcriptPath: string, messageId: string): SessionEntryLocatorPage | null
  getSessionEntryLocators?(
    transcriptPath: string,
    entryTypes?: string[],
    jsonlLines?: ReadonlySet<number>,
  ): SessionEntryLocatorPage | null
  /**
   * When every outstanding failure belongs to a single transcript, the paths
   * of those transcripts (empty when there are none). Null when the snapshot
   * as a whole cannot be trusted, or there are too many to overlay.
   */
  getSourceScopedFailurePaths?(): readonly string[] | null
}

export type SessionSourceRecord = {
  path: string
  size: number
  mtimeMs: number
  fileIdentity: string | null
  fingerprint: string
  indexedBytes: number
  parserVersion: number
  state: 'ready' | 'pending' | 'degraded'
  lastErrorCode: string | null
  updatedAtMs: number
}

export type PersistedBackfillState = {
  scope: string
  state: string
  watermark: string | null
  discovered: number
  indexed: number
  degraded: number
  lastErrorCode: string | null
  updatedAtMs: number
}

export interface SessionIndex extends SessionIndexReader, ActivityIndex {
  getSession(sessionId: string): IndexedSessionRow | null
  getSource(path: string): SessionSourceRecord | null
  listSources(): SessionSourceRecord[]
  countSources(): number
  getProjectionSeed(path: string): TranscriptProjection | null
  getBackfillState(scope: string): PersistedBackfillState | null
  updateSessionTitle?(sessionId: string, title: string): boolean
  findSessionEntryByMessageId(transcriptPath: string, messageId: string): SessionEntryLocatorPage | null
  getSessionEntryLocators(
    transcriptPath: string,
    entryTypes?: string[],
    jsonlLines?: ReadonlySet<number>,
  ): SessionEntryLocatorPage | null
}

type SessionRow = {
  transcript_path: string
  session_id: string
  project_path: string
  title: string
  created_at: string
  modified_at: string
  modified_at_ms: number
  message_count: number
  work_dir: string | null
  agent_profile?: 'standard' | 'lean'
  permission_mode: string | null
  runtime_provider_id: string | null
  runtime_provider_present: number
  runtime_model_id: string | null
  effort_level: string | null
  openai_fast_mode: number | null
  repository_json: string | null
  worktree_session_json: string | null
}

type SourceRow = {
  path: string
  size_bytes: number
  mtime_ms: number
  file_identity: string | null
  prefix_hash: string
  indexed_bytes: number
  parser_version: number
  state: SessionSourceRecord['state']
  last_error_code: string | null
  updated_at_ms: number
}

type BackfillRow = {
  scope: string
  state: string
  watermark: string | null
  discovered: number
  indexed: number
  degraded: number
  last_error_code: string | null
  updated_at_ms: number
}

type SessionEntryRow = {
  ordinal: number
  jsonl_line: number
  byte_start: number
  byte_length: number
  entry_type: string
  message_id: string | null
  role: string | null
  timestamp: string | null
  parent_tool_use_id: string | null
}

function boundedInteger(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(0, Math.trunc(value!))
}

/** A picker query must not scan an unbounded session table synchronously.
 * Past this many rows the page is a lower bound: exact matches already seen
 * stay ranked first, and the caller reports the total as incomplete. */
const UNICODE_METADATA_SCAN_ROWS = 4096

function searchUnicodeSessionMetadata(operation: LocalIndexReadOperation, needle: string, limit: number, offset: number): SessionIndexPage {
  const rank = (row: SessionRow): number => {
    const names = [row.title.toLowerCase(), row.session_id.toLowerCase()]
    if (![...names, row.work_dir?.toLowerCase() ?? '', row.project_path.toLowerCase()].some(value => value.includes(needle))) return -1
    return names.includes(needle) ? 3 : names.some(value => value.startsWith(needle)) ? 2 : names.some(value => value.includes(needle)) ? 1 : 0
  }
  const scan = (visit: (row: SessionRow) => boolean) => {
    let last: SessionRow | undefined
    let scanned = 0
    while (scanned < UNICODE_METADATA_SCAN_ROWS) {
      const rows = operation.all<SessionRow>(`
        SELECT * FROM sessions
        ${last ? 'WHERE modified_at_ms < ? OR (modified_at_ms = ? AND session_id > ?) OR (modified_at_ms = ? AND session_id = ? AND transcript_path > ?)' : ''}
        ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC LIMIT 256
      `, ...(last ? [last.modified_at_ms, last.modified_at_ms, last.session_id, last.modified_at_ms, last.session_id, last.transcript_path] : []))
      for (const row of rows) {
        if (!visit(row)) return
        if (++scanned >= UNICODE_METADATA_SCAN_ROWS) return
      }
      if (rows.length < 256) return
      last = rows[rows.length - 1]
    }
  }
  // One pass. The scan cap bounds how many matches can be retained, so the
  // page can be sliced after ranking instead of scanning the table twice.
  const buckets: SessionRow[][] = [[], [], [], []]
  scan(row => {
    const value = rank(row)
    if (value >= 0) buckets[value]!.push(row)
    return true
  })
  const ordered = [3, 2, 1, 0].flatMap(value => buckets[value]!)
  return { sessions: ordered.slice(offset, offset + limit).map(sessionFromRow), total: ordered.length }
}

function sessionFromRow(row: SessionRow): IndexedSessionRow {
  return {
    transcriptPath: row.transcript_path,
    id: row.session_id,
    projectPath: row.project_path,
    ...summaryFromRow(row),
  }
}

function summaryFromRow(row: SessionRow): SessionListSummary {
  const repository = parseStoredJson<PersistedRepositorySession>(row.repository_json)
  const worktreeSession = row.worktree_session_json === 'null'
    ? null
    : parseStoredJson<PersistedWorktreeSession>(row.worktree_session_json)
  return {
    title: row.title,
    createdAt: row.created_at,
    modifiedAt: row.modified_at,
    messageCount: row.message_count,
    workDir: row.work_dir,
    agentProfile: row.agent_profile ?? 'standard',
    ...(row.permission_mode ? { permissionMode: row.permission_mode } : {}),
    ...(row.runtime_provider_present === 1
      ? { runtimeProviderId: row.runtime_provider_id }
      : {}),
    ...(row.runtime_model_id ? { runtimeModelId: row.runtime_model_id } : {}),
    ...(row.effort_level ? { effortLevel: row.effort_level } : {}),
    ...(row.openai_fast_mode != null ? { openAIFastMode: row.openai_fast_mode === 1 } : {}),
    ...(repository ? { repository } : {}),
    ...(row.worktree_session_json !== null ? { worktreeSession } : {}),
  }
}

export type FileListSummaryLookup = (file: string, stat: Stats) => SessionListSummary | undefined

const COMPATIBLE_LIST_SCHEMA = 10
const COMPATIBLE_LIST_PARSER = 18

// Only the file-list boundary reads rows from a schema we cannot migrate.
// Validate the values used by grouping, workspace resolution and search before
// a single malformed row can reach any of those consumers.
const compatibleSummary = z.object({
  title: z.string(),
  createdAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
  modifiedAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
  messageCount: z.number().int().nonnegative(),
  workDir: z.string().nullable(),
  agentProfile: z.enum(['standard', 'lean']),
  permissionMode: z.string().optional(),
  runtimeProviderId: z.string().nullish(),
  runtimeModelId: z.string().optional(),
  effortLevel: z.string().optional(),
  repository: z.object({
    requestedWorkDir: z.string(),
    repoRoot: z.string(),
    worktree: z.boolean(),
    worktreePath: z.string().optional(),
  }).optional(),
  worktreeSession: z.object({
    originalCwd: z.string(),
    worktreePath: z.string(),
    worktreeName: z.string(),
    sessionId: z.string(),
  }).nullish(),
})

/**
 * The additive v10 layout kept the ordinary session projection. Only reuse that
 * known layout and parser for list summaries. Files still determine membership
 * and freshness. No locators, launch lookups or activity reads use this cache.
 */
export function readCompatibleFileSummaries(scope: string, databasePath: string): FileListSummaryLookup | null {
  prepareManagedDatabasePath({ scope, databasePath, filename: 'index-v1.sqlite' })
  const db = new Database(databasePath, { readonly: true })
  try {
    if (db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version !== COMPATIBLE_LIST_SCHEMA) return null
    const rows = db.query<SessionRow & { prefix_hash: string; is_team_worker: number }, [number]>(`
      SELECT s.transcript_path, s.session_id, s.project_path, s.title, s.created_at,
        s.modified_at, s.message_count, s.work_dir, s.permission_mode, s.agent_profile,
        s.runtime_provider_id, s.runtime_provider_present, s.runtime_model_id,
        s.effort_level, s.openai_fast_mode, s.repository_json, s.worktree_session_json,
        s.is_team_worker, f.prefix_hash
      FROM sessions s JOIN source_files f ON f.path = s.transcript_path
      WHERE f.state = 'ready' AND f.parser_version = ? AND s.session_kind IS NULL
        -- Older writers ignored an empty title after a rename. Only repeated
        -- custom titles are ambiguous. Stop at the second matching entry.
        AND NOT EXISTS (
          SELECT 1 FROM session_entries e INDEXED BY session_entries_kind_idx
          WHERE e.transcript_path = s.transcript_path AND e.entry_type = 'custom-title'
          LIMIT 1 OFFSET 1
        )
      LIMIT 20000
    `).all(COMPATIBLE_LIST_PARSER)
    const summaries = new Map(rows.map(row => [row.transcript_path, row]))
    return (file, stat) => {
      const row = summaries.get(file)
      if (!row || !stat.isFile() || typeof row.prefix_hash !== 'string' ||
        row.project_path !== basename(dirname(file)) || row.session_id !== basename(file, '.jsonl')) return
      const fingerprint = deserializeSourceFingerprint(row.prefix_hash)
      if (!fingerprint || fingerprint.parserVersion !== COMPATIBLE_LIST_PARSER ||
        fingerprint.indexedBytes !== stat.size ||
        fingerprint.size !== stat.size || fingerprint.mtimeMs !== stat.mtimeMs ||
        fingerprint.ctimeMs !== stat.ctimeMs ||
        (fingerprint.fileIdentity !== null && fingerprint.fileIdentity !== `${stat.dev}:${stat.ino}`)) return
      const summary = summaryFromRow(row)
      if ((row.repository_json !== null && !summary.repository) ||
        (row.worktree_session_json !== null && summary.worktreeSession === undefined) ||
        (row.is_team_worker !== 0 && row.is_team_worker !== 1) ||
        !compatibleSummary.safeParse(summary).success) return
      return { ...summary, isTeamWorker: row.is_team_worker === 1 }
    }
  } finally {
    db.close()
  }
}

function sourceFromRow(row: SourceRow): SessionSourceRecord {
  return {
    path: row.path,
    size: row.size_bytes,
    mtimeMs: row.mtime_ms,
    fileIdentity: row.file_identity,
    fingerprint: row.prefix_hash,
    indexedBytes: row.indexed_bytes,
    parserVersion: row.parser_version,
    state: row.state,
    lastErrorCode: row.last_error_code,
    updatedAtMs: row.updated_at_ms,
  }
}

function parseStoredJson<T>(value: string | null | undefined): T | undefined {
  if (value === null || value === undefined) return undefined
  try {
    return JSON.parse(value) as T
  } catch {
    return undefined
  }
}

function backfillFromRow(row: BackfillRow): PersistedBackfillState {
  return {
    scope: row.scope,
    state: row.state,
    watermark: row.watermark,
    discovered: row.discovered,
    indexed: row.indexed,
    degraded: row.degraded,
    lastErrorCode: row.last_error_code,
    updatedAtMs: row.updated_at_ms,
  }
}

const ENTRY_COLUMNS = `ordinal, jsonl_line, byte_start, byte_length, entry_type,
  message_id, role, timestamp, parent_tool_use_id`

function locatorFromRow(row: SessionEntryRow): TranscriptEntryLocator {
  return {
    ordinal: row.ordinal,
    jsonlLine: row.jsonl_line,
    byteStart: row.byte_start,
    byteLength: row.byte_length,
    entryType: row.entry_type,
    messageId: row.message_id,
    role: row.role,
    timestamp: row.timestamp,
    parentToolUseId: row.parent_tool_use_id,
  }
}

export function createSessionIndex(database: LocalIndexDatabase): SessionIndex {
  const activityIndex = createActivityIndex(database)
  return {
    ...activityIndex,
    listSessions(options): SessionIndexPage {
      const limit = boundedInteger(options?.limit, 50)
      const offset = boundedInteger(options?.offset, 0)
      const project = options?.project

      return database.read(operation => {
        const total = project === undefined
          ? operation.get<{ total: number }>('SELECT COUNT(*) AS total FROM sessions WHERE is_team_worker = 0')?.total ?? 0
          : operation.get<{ total: number }>(
            'SELECT COUNT(*) AS total FROM sessions WHERE is_team_worker = 0 AND project_path = ?',
            project,
          )?.total ?? 0
        const rows = project === undefined
          ? operation.all<SessionRow>(`
              SELECT transcript_path, session_id, project_path, title, created_at,
                modified_at, message_count, work_dir, permission_mode, agent_profile,
                runtime_provider_id, runtime_provider_present,
                runtime_model_id, effort_level, openai_fast_mode,
                repository_json, worktree_session_json
              FROM sessions
              WHERE is_team_worker = 0
              ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
              LIMIT ? OFFSET ?
            `, limit, offset)
          : operation.all<SessionRow>(`
              SELECT transcript_path, session_id, project_path, title, created_at,
                modified_at, message_count, work_dir, permission_mode, agent_profile,
                runtime_provider_id, runtime_provider_present,
                runtime_model_id, effort_level, openai_fast_mode,
                repository_json, worktree_session_json
              FROM sessions
              WHERE is_team_worker = 0 AND project_path = ?
              ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
              LIMIT ? OFFSET ?
            `, project, limit, offset)

        return { sessions: rows.map(sessionFromRow), total }
      })
    },

    getSessionSuggestionMetadata(sessionIds): IndexedSessionRow[] {
      const ids = [...new Set(sessionIds)].slice(0, 100)
      if (!ids.length) return []
      return database.read(operation => operation.all<SessionRow>(`
        SELECT transcript_path, session_id, project_path, title, created_at,
          modified_at, message_count, work_dir, permission_mode, agent_profile,
          runtime_provider_id, runtime_provider_present, runtime_model_id,
          effort_level, openai_fast_mode, repository_json, worktree_session_json
        FROM sessions WHERE session_id IN (${ids.map(() => '?').join(',')})
        ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
        LIMIT 100
      `, ...ids).map(sessionFromRow))
    },

    searchSessionMetadata(query, options): SessionIndexPage {
      const needle = query.trim().toLowerCase()
      const limit = Math.min(100, Math.max(1, boundedInteger(options?.limit, 30)))
      const offset = boundedInteger(options?.offset, 0)
      return database.read(operation => {
        // Bun SQLite's built-in lower() only folds ASCII. Keep common English
        // and uncased scripts on SQL, and scan metadata in bounded batches when
        // matching non-ASCII letters needs the same Unicode folding as JS.
        if (Array.from(needle).some(char => char.codePointAt(0)! > 127 && char.toLowerCase() !== char.toUpperCase())) {
          return searchUnicodeSessionMetadata(operation, needle, limit, offset)
        }
        // These Unicode capitals lowercase into ASCII (or an ASCII prefix),
        // so even an ASCII query must consider them on the fast path.
        const lower = (column: string) => `replace(replace(lower(${column}), 'K', 'k'), 'İ', 'i̇')`
        const title = lower('title')
        const sessionId = lower('session_id')
        const where = `instr(${title}, ?) > 0 OR instr(${sessionId}, ?) > 0 OR instr(${lower("coalesce(work_dir, '')")}, ?) > 0 OR instr(${lower('project_path')}, ?) > 0`
        const total = operation.get<{ total: number }>(`SELECT COUNT(*) AS total FROM sessions WHERE ${where}`, needle, needle, needle, needle)?.total ?? 0
        const rows = operation.all<SessionRow>(`
          SELECT transcript_path, session_id, project_path, title, created_at,
            modified_at, message_count, work_dir, permission_mode, agent_profile,
            runtime_provider_id, runtime_provider_present, runtime_model_id,
            effort_level, openai_fast_mode, repository_json, worktree_session_json
          FROM sessions WHERE ${where}
          ORDER BY CASE
            WHEN ? = '' THEN 0
            WHEN ${title} = ? OR ${sessionId} = ? THEN 3
            WHEN instr(${title}, ?) = 1 OR instr(${sessionId}, ?) = 1 THEN 2
            WHEN instr(${title}, ?) > 0 OR instr(${sessionId}, ?) > 0 THEN 1
            ELSE 0 END DESC,
            modified_at_ms DESC, session_id ASC, transcript_path ASC
          LIMIT ? OFFSET ?
        `, needle, needle, needle, needle, needle, needle, needle, needle, needle, needle, needle, limit, offset)
        return { sessions: rows.map(sessionFromRow), total }
      })
    },

    findSessionFiles(sessionId): SessionFileMatch[] {
      return database.read(operation => operation.all<{
        transcript_path: string
        project_path: string
      }>(`
          SELECT sessions.transcript_path, sessions.project_path
          FROM sessions
          JOIN source_files ON source_files.path = sessions.transcript_path
          WHERE sessions.session_id = ?
          ORDER BY source_files.mtime_ms DESC, sessions.transcript_path ASC
        `, sessionId).map(row => ({
        filePath: row.transcript_path,
        projectDir: row.project_path,
      })))
    },

    getSession(sessionId): IndexedSessionRow | null {
      return database.read(operation => {
        const row = operation.get<SessionRow>(`
          SELECT transcript_path, session_id, project_path, title, created_at,
            modified_at, message_count, work_dir, permission_mode, agent_profile,
            runtime_provider_id, runtime_provider_present,
            runtime_model_id, effort_level, openai_fast_mode,
            repository_json, worktree_session_json
          FROM sessions
          WHERE session_id = ?
          ORDER BY modified_at_ms DESC, transcript_path ASC
          LIMIT 1
        `, sessionId)
        return row ? sessionFromRow(row) : null
      })
    },

    updateSessionTitle(sessionId, title): boolean {
      return database.write(operation => operation.run(
        'UPDATE sessions SET title = ? WHERE session_id = ?',
        title,
        sessionId,
      ).changes > 0)
    },

    findSearchCandidates(filters): IndexedSessionSearchCandidate[] {
      const clauses: string[] = []
      const values: Array<string | number> = []
      if (filters.project !== undefined) {
        clauses.push('project_path = ?')
        values.push(filters.project)
      }
      if (filters.modifiedAfterMs !== undefined) {
        clauses.push('modified_at_ms >= ?')
        values.push(filters.modifiedAfterMs)
      }
      if (filters.modifiedBeforeMs !== undefined) {
        clauses.push('modified_at_ms <= ?')
        values.push(filters.modifiedBeforeMs)
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
      return database.read(operation => operation.all<Pick<
        SessionRow,
        | 'transcript_path'
        | 'session_id'
        | 'project_path'
        | 'title'
        | 'modified_at'
        | 'work_dir'
      >>(`
          SELECT transcript_path, session_id, project_path, title,
            modified_at, work_dir
          FROM sessions
          ${where}
          ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
        `, ...values).map(row => ({
        transcriptPath: row.transcript_path,
        id: row.session_id,
        title: row.title,
        modifiedAt: row.modified_at,
        projectPath: row.project_path,
        workDir: row.work_dir,
      })))
    },

    getSource(path): SessionSourceRecord | null {
      return database.read(operation => {
        const row = operation.get<SourceRow>(`
          SELECT path, size_bytes, mtime_ms, file_identity, prefix_hash,
            indexed_bytes, parser_version, state, last_error_code, updated_at_ms
          FROM source_files
          WHERE path = ?
        `, path)
        return row ? sourceFromRow(row) : null
      })
    },

    listSources(): SessionSourceRecord[] {
      return database.read(operation => operation.all<SourceRow>(`
          SELECT path, size_bytes, mtime_ms, file_identity, prefix_hash,
            indexed_bytes, parser_version, state, last_error_code, updated_at_ms
          FROM source_files
          ORDER BY path ASC
        `).map(sourceFromRow))
    },

    countSources(): number {
      return database.read(operation => operation.get<{ count: number }>(`
          SELECT COUNT(*) AS count
          FROM source_files
        `)?.count ?? 0)
    },

    getProjectionSeed(path): TranscriptProjection | null {
      return database.read(operation => {
        const row = operation.get<SessionRow & {
          indexed_bytes: number
          size_bytes: number
        }>(`
          SELECT sessions.transcript_path, sessions.session_id,
            sessions.project_path, sessions.title, sessions.created_at,
            sessions.modified_at, sessions.modified_at_ms,
            sessions.message_count, sessions.work_dir,
            sessions.permission_mode, sessions.agent_profile, sessions.runtime_provider_id,
            sessions.runtime_provider_present,
            sessions.runtime_model_id, sessions.effort_level, sessions.openai_fast_mode,
            sessions.repository_json, sessions.worktree_session_json,
            source_files.indexed_bytes, source_files.size_bytes
          FROM sessions
          JOIN source_files ON source_files.path = sessions.transcript_path
          WHERE sessions.transcript_path = ?
        `, path)
        if (!row) return null
        const repository = parseStoredJson<NonNullable<TranscriptProjection['summary']['repository']>>(
          row.repository_json,
        )
        const worktreeSession = row.worktree_session_json === 'null'
          ? null
          : parseStoredJson<NonNullable<TranscriptProjection['summary']['worktreeSession']>>(
            row.worktree_session_json,
          )
        return {
          summary: {
            title: row.title,
            createdAt: row.created_at,
            modifiedAt: row.modified_at,
            messageCount: row.message_count,
            workDir: row.work_dir,
            agentProfile: row.agent_profile ?? 'standard',
            ...(row.permission_mode ? { permissionMode: row.permission_mode } : {}),
            ...(row.runtime_provider_present === 1
              ? { runtimeProviderId: row.runtime_provider_id }
              : {}),
            ...(row.runtime_model_id ? { runtimeModelId: row.runtime_model_id } : {}),
            ...(row.effort_level ? { effortLevel: row.effort_level } : {}),
            ...(row.openai_fast_mode != null ? { openAIFastMode: row.openai_fast_mode === 1 } : {}),
            ...(repository ? { repository } : {}),
            ...(row.worktree_session_json !== null
              ? { worktreeSession }
              : {}),
          },
          indexedBytes: row.indexed_bytes,
          pendingTailBytes: row.size_bytes - row.indexed_bytes,
          // v1 intentionally does not persist reducer internals. A process restart
          // therefore rebuilds this source before accepting a later append.
          malformedLineCount: 0,
        }
      })
    },

    getBackfillState(scope): PersistedBackfillState | null {
      return database.read(operation => {
        const row = operation.get<BackfillRow>(`
          SELECT scope, state, watermark, discovered, indexed, degraded,
            last_error_code, updated_at_ms
          FROM backfill_state
          WHERE scope = ?
        `, scope)
        return row ? backfillFromRow(row) : null
      })
    },

    findSessionEntryByMessageId(transcriptPath, messageId) {
      if (!messageId) return null
      return database.read(operation => {
        // Message IDs can repeat across files and recovery may have appended
        // a later copy within this file. The projection keeps the last UUID.
        // Unary `+ordinal` prevents SQLite from walking the primary key
        // (transcript_path, ordinal) backwards for LIMIT 1 instead of seeking
        // session_entries_message_idx (message_id, transcript_path) in O(log N).
        const row = operation.get<SourceRow & SessionEntryRow>(`
          SELECT source.*, ${ENTRY_COLUMNS}
          FROM session_entries
          JOIN source_files AS source ON source.path = transcript_path
          WHERE message_id = ? AND transcript_path = ?
            AND source.state = 'ready' AND source.indexed_bytes = source.size_bytes
          ORDER BY +ordinal DESC LIMIT 1
        `, messageId, transcriptPath)
        return row ? { source: sourceFromRow(row), entries: [locatorFromRow(row)] } : null
      })
    },

    getSessionEntryLocators(transcriptPath, entryTypes, jsonlLines): SessionEntryLocatorPage | null {
      const normalizedTypes = entryTypes === undefined
        ? undefined
        : [...new Set(entryTypes.filter(type => type.length > 0))].slice(0, 32)
      return database.read(operation => {
        const source = operation.get<SourceRow>(`
          SELECT path, size_bytes, mtime_ms, file_identity, prefix_hash,
            indexed_bytes, parser_version, state, last_error_code, updated_at_ms
          FROM source_files
          WHERE path = ?
        `, transcriptPath)
        if (!source) return null

        if (normalizedTypes?.length === 0 || jsonlLines?.size === 0) {
          return { source: sourceFromRow(source), entries: [] }
        }

        const bindings = [transcriptPath]
        let filters = ''
        if (normalizedTypes) {
          filters += ` AND entry_type IN (${normalizedTypes.map(() => '?').join(', ')})`
          bindings.push(...normalizedTypes)
        }
        if (jsonlLines) {
          // JSONL lines start at 1, projected ordinals at 0. Seek the existing
          // composite primary key (transcript_path, ordinal) and verify the
          // physical line on every hit. Even when skipped/blank lines create a
          // gap (`jsonl_line > ordinal + 1`), `jsonl_line` is strictly
          // increasing with `ordinal` and `gap = jsonl_line - (ordinal + 1)` is
          // monotonically non-decreasing, so each sparse target lies within the
          // tight PK window `[target - 1 - maxGap, target - 1]` and can be
          // found in O(log(min(N, maxGap))) PK point lookups instead of O(N).
          const tail = operation.get<SessionEntryRow>(`
            SELECT ${ENTRY_COLUMNS}
            FROM session_entries WHERE transcript_path = ?
            ORDER BY ordinal DESC LIMIT 1
          `, transcriptPath)
          if (!tail) {
            return { source: sourceFromRow(source), entries: [] }
          }
          const maxGap = tail.jsonl_line - (tail.ordinal + 1)
          const lines = [...jsonlLines]
          const single = lines.length === 1
          const encoded = single ? undefined : JSON.stringify(lines)
          if (maxGap === 0) {
            const aligned = operation.all<SessionEntryRow>(`
              SELECT ${ENTRY_COLUMNS} FROM session_entries
              WHERE transcript_path = ?
                AND ordinal ${single ? '= ? - 1' : 'IN (SELECT value - 1 FROM json_each(?))'}
                AND jsonl_line = ordinal + 1
              ORDER BY ordinal ASC
            `, transcriptPath, encoded ?? lines[0]!)
            if (aligned.length === lines.length) {
              const selected = normalizedTypes
                ? aligned.filter(row => normalizedTypes.includes(row.entry_type))
                : aligned
              return { source: sourceFromRow(source), entries: selected.map(locatorFromRow) }
            }
          } else if (maxGap > 0 && lines.length <= 512 && lines.length * 16 < tail.ordinal + 1) {
            // Batched gap-tightening interpolation search on composite PK (transcript_path, ordinal).
            // Because jsonl_line increases by at least 1 per ordinal, any probe with
            // delta = targetLine - row.jsonl_line tightens the feasible ordinal window
            // to [row.ordinal + 1, row.ordinal + delta] (when delta > 0) or
            // [row.ordinal + delta, row.ordinal - 1] (when delta < 0), converging in
            // 1-2 batched SQL queries on typical gaps and O(log(min(N, maxGap))) worst case.
            const sortedLines = lines.slice().sort((a, b) => a - b)
            type SearchTarget = {
              line: number
              lo: number
              hi: number
              leftOrd: number
              leftLine: number
              rightOrd: number
              rightLine: number
              prevSpan: number
            }
            const matchedByLine = new Map<number, SessionEntryRow>()
            let active: SearchTarget[] = []
            for (const targetLine of sortedLines) {
              if (targetLine < 1 || targetLine > tail.jsonl_line) continue
              if (targetLine === tail.jsonl_line) {
                matchedByLine.set(targetLine, tail)
                continue
              }
              const lo = Math.max(0, targetLine - 1 - maxGap)
              const hi = Math.min(tail.ordinal - 1, targetLine - 1)
              if (lo > hi) continue
              active.push({
                line: targetLine,
                lo,
                hi,
                leftOrd: -1,
                leftLine: 0,
                rightOrd: tail.ordinal,
                rightLine: tail.jsonl_line,
                prevSpan: hi - lo + 1,
              })
            }
            const probeBudget = Math.max(64, Math.floor((tail.ordinal + 1) / 8))
            let probesUsed = 0
            let round = 0
            let monotonicValid = true

            while (active.length > 0 && monotonicValid) {
              const probeByTarget = new Map<SearchTarget, number>()
              const uniqueProbes: number[] = []
              const seenProbes = new Set<number>()
              for (const target of active) {
                const span = target.hi - target.lo + 1
                const lineSpan = target.rightLine - target.leftLine
                const ordSpan = target.rightOrd - target.leftOrd
                let guess: number
                if (lineSpan > 0 && ordSpan > 0 && (round === 0 || span * 2 <= target.prevSpan)) {
                  const interp = target.leftOrd + Math.round(((target.line - target.leftLine) * ordSpan) / lineSpan)
                  guess = Math.max(target.lo, Math.min(target.hi, interp))
                } else {
                  guess = (target.lo + target.hi) >>> 1
                }
                target.prevSpan = span
                probeByTarget.set(target, guess)
                if (!seenProbes.has(guess)) {
                  seenProbes.add(guess)
                  uniqueProbes.push(guess)
                }
              }
              probesUsed += uniqueProbes.length
              if (probesUsed > probeBudget) {
                monotonicValid = false
                break
              }

              const rowsByOrdinal = new Map<number, SessionEntryRow>()
              if (uniqueProbes.length === 1) {
                const row = operation.get<SessionEntryRow>(`
                  SELECT ${ENTRY_COLUMNS} FROM session_entries
                  WHERE transcript_path = ? AND ordinal = ?
                `, transcriptPath, uniqueProbes[0]!)
                if (!row) { monotonicValid = false; break }
                rowsByOrdinal.set(row.ordinal, row)
              } else {
                const rows = operation.all<SessionEntryRow>(`
                  SELECT ${ENTRY_COLUMNS} FROM session_entries
                  WHERE transcript_path = ?
                    AND ordinal IN (SELECT value FROM json_each(?))
                `, transcriptPath, JSON.stringify(uniqueProbes))
                if (rows.length !== uniqueProbes.length) { monotonicValid = false; break }
                for (const row of rows) rowsByOrdinal.set(row.ordinal, row)
              }

              const nextActive: SearchTarget[] = []
              for (const target of active) {
                const ord = probeByTarget.get(target)!
                const row = rowsByOrdinal.get(ord)
                if (!row || row.jsonl_line < ord + 1 || row.jsonl_line > ord + 1 + maxGap) {
                  monotonicValid = false
                  break
                }
                const delta = target.line - row.jsonl_line
                if (delta === 0) {
                  matchedByLine.set(target.line, row)
                  continue
                }
                if (delta > 0) {
                  if (ord >= target.rightOrd || row.jsonl_line >= target.rightLine) {
                    monotonicValid = false
                    break
                  }
                  target.leftOrd = ord
                  target.leftLine = row.jsonl_line
                  target.lo = Math.max(target.lo, ord + 1)
                  target.hi = Math.min(target.hi, ord + delta)
                } else {
                  if (target.leftOrd >= 0 && (ord <= target.leftOrd || row.jsonl_line <= target.leftLine)) {
                    monotonicValid = false
                    break
                  }
                  target.rightOrd = ord
                  target.rightLine = row.jsonl_line
                  target.hi = Math.min(target.hi, ord - 1)
                  target.lo = Math.max(target.lo, ord + delta)
                }
                if (target.lo <= target.hi) {
                  nextActive.push(target)
                }
              }
              active = nextActive
              round += 1
            }

            if (monotonicValid) {
              const matched: SessionEntryRow[] = []
              for (const targetLine of sortedLines) {
                const row = matchedByLine.get(targetLine)
                if (row && (!normalizedTypes || normalizedTypes.includes(row.entry_type))) {
                  matched.push(row)
                }
              }
              return { source: sourceFromRow(source), entries: matched.map(locatorFromRow) }
            }
          }
          filters += ' AND jsonl_line IN (SELECT value FROM json_each(?))'
          bindings.push(encoded ?? JSON.stringify(lines))
        }
        const rows = operation.all<SessionEntryRow>(`
          SELECT ${ENTRY_COLUMNS} FROM session_entries
          WHERE transcript_path = ?${filters}
          ORDER BY ordinal ASC
        `, ...bindings)
        return {
          source: sourceFromRow(source),
          entries: rows.map(locatorFromRow),
        }
      })
    },
  }
}
